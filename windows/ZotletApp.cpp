// Zotlet.exe — a thin native shell around zotlet's own HTTP server (Java) and its two pages (the library and
// the ocrp reader) in Microsoft Edge WebView2. No third-party code beyond the WebView2 loader DLL.
// One file, built for x64 and arm64 with: zig c++ -std=c++17 -O2 -DNDEBUG -DUNICODE -D_UNICODE
//   -target x86_64-windows-gnu|aarch64-windows-gnu -municode -static -Wl,--subsystem,windows
// Behaviour mirrors macos/ZotletApp.swift: two windows, a [z] tray icon, downloads through a Save dialog,
// and a quit handshake that lets the reader flush unsaved notes into its PDFs before the server stops.
// Ctrl+S/O/F are deliberately NOT handled by the menus: the pages own them.
#include <windows.h>
#include "EventToken.h"
#include "WebView2.h"
#include <shellapi.h>
#include <winhttp.h>
#include <commdlg.h>
#include <shlwapi.h>
#include <atomic>
#include <string>

// ---------- constants ----------
#define APP_MUTEX L"Local\\zotlet-app-instance"
#define TRAY_MSG (WM_APP + 1)
#define CLASS_LIB L"zotlet-library"
#define CLASS_READER L"zotlet-reader"
#define DEFAULT_PORT 23121
#define IDI_APPICON 1
#define IDM_FILE_LIB 2001
#define IDM_FILE_READER 2002
#define IDM_FILE_CLOSE 2003
#define IDM_FILE_QUIT 2004
#define IDM_VIEW_RELOAD 2005
#define IDM_VIEW_FULL 2006
#define IDM_HELP_ABOUT 2007
#define IDM_TRAY_LIB 2101
#define IDM_TRAY_READER 2102
#define IDM_TRAY_FOLDER 2103
#define IDM_TRAY_LOG 2104
#define IDM_TRAY_QUIT 2105

// ---------- small helpers ----------
static std::wstring Utf8To16(const std::string& s) {
    if (s.empty()) return std::wstring();
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    std::wstring w(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), &w[0], n);
    return w;
}
static std::wstring ExeDir() {
    wchar_t path[MAX_PATH]; DWORD n = GetModuleFileNameW(nullptr, path, MAX_PATH);
    std::wstring p(path, n);
    size_t s = p.find_last_of(L'\\');
    return s == std::wstring::npos ? L"." : p.substr(0, s);
}
/// %USERPROFILE%\.zotlet (ZOTLET_HOME overrides, like start-java.sh), created on demand.
static std::wstring ZotletHome() {
    wchar_t env[MAX_PATH]; DWORD n = GetEnvironmentVariableW(L"ZOTLET_HOME", env, MAX_PATH);
    std::wstring home;
    if (n > 0 && n < MAX_PATH) home = env;
    else {
        wchar_t profile[MAX_PATH]; n = GetEnvironmentVariableW(L"USERPROFILE", profile, MAX_PATH);
        home = (n > 0 && n < MAX_PATH ? std::wstring(profile) : std::wstring(L".")) + L"\\.zotlet";
    }
    CreateDirectoryW(home.c_str(), nullptr);
    return home;
}
static CRITICAL_SECTION g_logLock;
static void Log(const std::wstring& text) {
    EnterCriticalSection(&g_logLock);
    FILE* f = nullptr;
    _wfopen_s(&f, (ZotletHome() + L"\\zotlet.log").c_str(), L"a, ccs=UTF-8");
    if (f) { SYSTEMTIME t; GetLocalTime(&t);
        fwprintf(f, L"[%04u-%02u-%02u %02u:%02u:%02u] %s\n", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, text.c_str());
        fclose(f); }
    LeaveCriticalSection(&g_logLock);
}
/// One synchronous GET with a timeout; returns the body on a 2xx answer, empty otherwise.
static std::string HttpGet(int port, const wchar_t* path, DWORD timeoutMs) {
    std::string out;
    HINTERNET session = WinHttpOpen(L"zotlet-app/1.0", WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!session) return out;
    WinHttpSetTimeouts(session, (int)timeoutMs, (int)timeoutMs, (int)timeoutMs, (int)timeoutMs);
    HINTERNET connect = WinHttpConnect(session, L"127.0.0.1", (INTERNET_PORT)port, 0);
    if (connect) {
        HINTERNET request = WinHttpOpenRequest(connect, L"GET", path, nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, 0);
        if (request) {
            if (WinHttpSendRequest(request, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) && WinHttpReceiveResponse(request, nullptr)) {
                DWORD status = 0, size = sizeof(status);
                WinHttpQueryHeaders(request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &status, &size, WINHTTP_NO_HEADER_INDEX);
                if (status >= 200 && status < 300) {
                    char buf[4096]; DWORD read = 0;
                    while (WinHttpReadData(request, buf, sizeof(buf), &read) && read) out.append(buf, read);
                }
            }
            WinHttpCloseHandle(request);
        }
        WinHttpCloseHandle(connect);
    }
    WinHttpCloseHandle(session);
    return out;
}
static int g_port = DEFAULT_PORT;
static std::wstring BaseUrl() { return L"http://127.0.0.1:" + std::to_wstring(g_port); }
/// An HRESULT as 0x%08lX (what zotlet.log and the error box show).
static std::wstring Hex(HRESULT hr) { wchar_t b[16]; swprintf(b, 16, L"0x%08lX", (unsigned long)hr); return b; }

// ---------- the server: one child JVM, or one that is already running ----------
static HANDLE g_job = nullptr;
static HANDLE g_child = nullptr;
static HANDLE g_childPipe = nullptr;
static CRITICAL_SECTION g_outLock;
static std::string g_childOutput;
static bool g_ownsServer = false;

static void StopServer() {
    if (!g_ownsServer) return;
    if (g_job) { TerminateJobObject(g_job, 0); CloseHandle(g_job); g_job = nullptr; }
    if (g_child) { TerminateProcess(g_child, 0); CloseHandle(g_child); g_child = nullptr; }
}
/// The port from the printed line "zotlet · http://127.0.0.1:<port>/  <version>".
static int PortFromOutput() {
    const std::string marker = "zotlet \xC2\xB7 http://127.0.0.1:";
    EnterCriticalSection(&g_outLock);
    size_t p = g_childOutput.rfind(marker);
    int n = 0;
    if (p != std::string::npos) {
        p += marker.size();
        while (p < g_childOutput.size() && g_childOutput[p] >= '0' && g_childOutput[p] <= '9') { n = n * 10 + (g_childOutput[p] - '0'); ++p; }
    }
    LeaveCriticalSection(&g_outLock);
    return n;
}
static bool Ping(int port) {
    std::string body = HttpGet(port, L"/api/ping", 1200);
    return body.find("\"app\":\"zotlet\"") != std::string::npos;
}
/// Something answers on this port (a zotlet, or another program).
static bool PortBusy(int port) { return !HttpGet(port, L"/api/ping", 600).empty(); }

static DWORD WINAPI ReadChildOutput(LPVOID) {
    char buf[4096]; DWORD read = 0;
    for (;;) {
        if (!ReadFile(g_childPipe, buf, sizeof(buf), &read, nullptr) || !read) break;
        EnterCriticalSection(&g_outLock); g_childOutput.append(buf, read); LeaveCriticalSection(&g_outLock);
        Log(Utf8To16(std::string(buf, read)));
    }
    return 0;
}
/// Starts the server if needed; blocks until /api/ping answers (up to ~30 s).
static bool StartServer() {
    InitializeCriticalSectionAndSpinCount(&g_outLock, 0x400);
    if (Ping(DEFAULT_PORT)) { g_port = DEFAULT_PORT; g_ownsServer = false; Log(L"server: zotlet is already running on port 23121, using it"); return true; }
    if (PortBusy(DEFAULT_PORT)) g_port = 0;  // another program holds 23121: Java picks a free port
    std::wstring exe = ExeDir();
    std::wstring java = exe + L"\\jre\\bin\\java.exe";
    if (GetFileAttributesW(java.c_str()) == INVALID_FILE_ATTRIBUTES) java = L"java.exe";  // a build without a bundled runtime
    std::wstring jar = exe + L"\\app\\lib\\zotlet.jar";
    std::wstring args = L"\"" + java + L"\" -Dzotlet.home=" + exe + L"\\app -jar \"" + jar + L"\" web --port " + std::to_wstring(g_port);
    // The job object exists before the process, and the process is created suspended and assigned before it
    // runs: java.exe can never spawn a child (powershell for Word) outside the job, so nothing leaks.
    g_job = CreateJobObjectW(nullptr, nullptr);
    if (g_job) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = {};
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(g_job, JobObjectExtendedLimitInformation, &info, sizeof(info));
    }
    SECURITY_ATTRIBUTES sa = { sizeof(sa), nullptr, TRUE };
    HANDLE outRead = nullptr, outWrite = nullptr;
    if (!CreatePipe(&outRead, &outWrite, &sa, 0)) { Log(L"server: could not create the output pipe"); return false; }
    SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);
    STARTUPINFOW si = {}; si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    si.hStdOutput = outWrite; si.hStdError = outWrite;
    si.hStdInput = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);  // a real handle: the JVM and PowerShell must not see an invalid one
    PROCESS_INFORMATION pi = {};
    std::wstring cwd = exe + L"\\app";
    // no --open: the browser is not opened because the window is this one (Main.java opens it only with --open)
    if (!CreateProcessW(nullptr, &args[0], nullptr, nullptr, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, cwd.c_str(), &si, &pi)) {
        Log(L"server: could not start Java (error " + std::to_wstring(GetLastError()) + L")");
        CloseHandle(outRead); CloseHandle(outWrite);
        return false;
    }
    CloseHandle(outWrite);
    if (si.hStdInput && si.hStdInput != INVALID_HANDLE_VALUE) CloseHandle(si.hStdInput);
    if (g_job && !AssignProcessToJobObject(g_job, pi.hProcess)) Log(L"server: could not add Java to the job object");
    ResumeThread(pi.hThread);
    CloseHandle(pi.hThread);
    g_child = pi.hProcess;
    g_childPipe = outRead;
    HANDLE reader = CreateThread(nullptr, 0, ReadChildOutput, nullptr, 0, nullptr);
    if (reader) CloseHandle(reader);
    g_ownsServer = true;
    ULONGLONG deadline = GetTickCount64() + 30000;
    while (GetTickCount64() < deadline) {
        Sleep(200);
        if (g_port == 0) { int n = PortFromOutput(); if (n > 0) g_port = n; }
        if (g_port > 0 && Ping(g_port)) { Log(L"server: started on port " + std::to_wstring(g_port)); return true; }
        if (WaitForSingleObject(g_child, 0) == WAIT_OBJECT_0) { Log(L"server: Java exited"); return false; }
    }
    Log(L"server: no answer within 30 s");
    return false;
}

// ---------- a small COM callback helper (no wrl.h in mingw) ----------
// WebView2 asks handlers for IAgileObject (a free-threaded marker) when it marshals them; the callbacks
// here are plain lambdas that only touch UI-thread state from WebView2's UI-thread callbacks, so they are
// agile in the sense WebView2 needs and answer yes.
static const IID kIIDAgileObject = {0x94ea2b94,0xe9cc,0x49e0,{0xc0,0xff,0xee,0x64,0xca,0x8f,0x5b,0x90}};  // IAgileObject (objidl.h declares it non-static)
template <typename I>
class ComBase : public I {
    ULONG ref_ = 1;
    IID iid_;
protected:
    explicit ComBase(const IID& iid) : iid_(iid) {}
    virtual ~ComBase() = default;
public:
    STDMETHODIMP QueryInterface(REFIID riid, void** out) {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (riid == IID_IUnknown || riid == iid_) { *out = static_cast<I*>(this); AddRef(); return S_OK; }
        if (riid == kIIDAgileObject) { *out = static_cast<I*>(this); AddRef(); return S_OK; }
        return E_NOINTERFACE;
    }
    STDMETHODIMP_(ULONG) AddRef() { return InterlockedIncrement(&ref_); }
    STDMETHODIMP_(ULONG) Release() { ULONG r = InterlockedDecrement(&ref_); if (!r) delete this; return r; }
};
template <typename F>
class EnvCompletedHandler final : public ComBase<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler> {
    F f;
public:
    explicit EnvCompletedHandler(F&& g) : ComBase(IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(HRESULT hr, ICoreWebView2Environment* env) override { f(hr, env); return S_OK; }
};
template <typename F>
class ControllerCompletedHandler final : public ComBase<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler> {
    F f;
public:
    explicit ControllerCompletedHandler(F&& g) : ComBase(IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(HRESULT hr, ICoreWebView2Controller* controller) override { f(hr, controller); return S_OK; }
};
template <typename F>
class ScriptCompletedHandler final : public ComBase<ICoreWebView2ExecuteScriptCompletedHandler> {
    F f;
public:
    explicit ScriptCompletedHandler(F&& g) : ComBase(IID_ICoreWebView2ExecuteScriptCompletedHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(HRESULT hr, LPCWSTR resultJson) override { f(hr, resultJson); return S_OK; }
};
template <typename F>
class NewWindowRequestedHandler final : public ComBase<ICoreWebView2NewWindowRequestedEventHandler> {
    F f;
public:
    explicit NewWindowRequestedHandler(F&& g) : ComBase(IID_ICoreWebView2NewWindowRequestedEventHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(ICoreWebView2* sender, ICoreWebView2NewWindowRequestedEventArgs* args) override { f(sender, args); return S_OK; }
};
template <typename F>
class DownloadStartingHandler final : public ComBase<ICoreWebView2DownloadStartingEventHandler> {
    F f;
public:
    explicit DownloadStartingHandler(F&& g) : ComBase(IID_ICoreWebView2DownloadStartingEventHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(ICoreWebView2* sender, ICoreWebView2DownloadStartingEventArgs* args) override { f(sender, args); return S_OK; }
};
template <typename F>
class DocumentTitleChangedHandler final : public ComBase<ICoreWebView2DocumentTitleChangedEventHandler> {
    F f;
public:
    explicit DocumentTitleChangedHandler(F&& g) : ComBase(IID_ICoreWebView2DocumentTitleChangedEventHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(ICoreWebView2* sender, IUnknown* args) override { f(sender); return S_OK; }
};

// ---------- windows, webviews ----------
enum Kind { KindLibrary, KindReader };
struct WindowInfo {
    Kind kind = KindLibrary;
    HWND hwnd = nullptr;
    ICoreWebView2Controller* controller = nullptr;  // AddRef'd by WebView2; released once on quit
    ICoreWebView2* web = nullptr;
    EventRegistrationToken newWindowToken{}, downloadToken{}, titleToken{};
    std::wstring pendingUrl;  // a navigation asked for before the controller existed
    bool creating = false;    // CreateCoreWebView2Controller is in flight (it completes on the message loop)
};
static WindowInfo g_lib, g_reader;
static ICoreWebView2Environment* g_env = nullptr;
static bool g_terminating = false;
static NOTIFYICONDATAW g_tray = {};
static HACCEL g_accel = nullptr;

static RECT LoadBounds(Kind kind) {
    RECT r = { 0, 0, 0, 0 };
    const wchar_t* pfx = kind == KindLibrary ? L"lib" : L"reader";
    static const wchar_t keys[4] = { L'x', L'y', L'w', L'h' };
    bool ok = true;
    for (int i = 0; i < 4; ++i) {
        wchar_t name[16]; wsprintfW(name, L"%ls.%lc", pfx, keys[i]);
        DWORD v = 0, cb = sizeof(v), type = 0;
        if (RegGetValueW(HKEY_CURRENT_USER, L"Software\\zotlet", name, RRF_RT_REG_DWORD, &type, &v, &cb) != ERROR_SUCCESS) ok = false;
        else (&r.left)[i] = (LONG)v;
    }
    if (!ok || r.right < 200 || r.bottom < 200) { r.left = r.top = r.right = r.bottom = 0; }
    return r;
}
static void SaveBounds(WindowInfo* w) {
    if (!w->hwnd) return;
    RECT r; GetWindowRect(w->hwnd, &r);
    HKEY key;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, L"Software\\zotlet", 0, nullptr, 0, KEY_WRITE, nullptr, &key, nullptr) == ERROR_SUCCESS) {
        const wchar_t* pfx = w->kind == KindLibrary ? L"lib" : L"reader";
        static const wchar_t keys[4] = { L'x', L'y', L'w', L'h' };
        LONG vals[4] = { r.left, r.top, r.right - r.left, r.bottom - r.top };
        for (int i = 0; i < 4; ++i) { wchar_t name[16]; wsprintfW(name, L"%ls.%lc", pfx, keys[i]); RegSetValueExW(key, name, 0, REG_DWORD, (const BYTE*)&vals[i], sizeof(DWORD)); }
        RegCloseKey(key);
    }
}
static void ShowLibrary();
static void ShowReader(const std::wstring& url);
static LRESULT CALLBACK WndProc(HWND, UINT, WPARAM, LPARAM);
static void BeginQuit();
static void WireEvents(WindowInfo* w);

/// Creates the webview of a window (once) and navigates to `url` when given.
static void EnsureWebView(WindowInfo* w, const std::wstring& url) {
    if (!url.empty()) w->pendingUrl = url;
    if (w->web) { if (!w->pendingUrl.empty()) { w->web->Navigate(w->pendingUrl.c_str()); w->pendingUrl.clear(); } return; }
    if (!g_env || !w->hwnd || w->creating) return;  // one controller per window
    w->creating = true;
    g_env->CreateCoreWebView2Controller(w->hwnd,
        new ControllerCompletedHandler([w](HRESULT hr, ICoreWebView2Controller* controller) {
            w->creating = false;
            if (FAILED(hr) || !controller) { Log(L"webview: could not create the controller (" + Hex(hr) + L")"); return; }
            w->controller = controller;
            controller->get_CoreWebView2(&w->web);
            ICoreWebView2Settings* settings = nullptr;
            if (SUCCEEDED(w->web->get_Settings(&settings)) && settings) {
                settings->put_IsStatusBarEnabled(FALSE);  // no URL hover bar: the pages are the app
                settings->put_AreDefaultContextMenusEnabled(TRUE);
                settings->put_AreDevToolsEnabled(TRUE);
                settings->Release();
            }
            RECT rc; GetClientRect(w->hwnd, &rc);
            controller->put_Bounds(rc);
            controller->put_IsVisible(TRUE);
            WireEvents(w);
            if (!w->pendingUrl.empty()) { w->web->Navigate(w->pendingUrl.c_str()); w->pendingUrl.clear(); }
        }));
}

static void WireEvents(WindowInfo* w) {
    if (!w->web) return;
    // New windows: /ocrp goes to the one Reader window, anything http(s) to the default browser.
    w->web->add_NewWindowRequested(
        new NewWindowRequestedHandler([](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) {
            LPWSTR uri = nullptr;
            if (FAILED(args->get_Uri(&uri)) || !uri) return;
            std::wstring url(uri); CoTaskMemFree(uri);
            std::wstring rest = url, scheme, host, path;
            size_t p = rest.find(L"://");
            if (p != std::wstring::npos) { scheme = rest.substr(0, p); rest = rest.substr(p + 3); }
            p = rest.find(L'/');
            if (p != std::wstring::npos) { host = rest.substr(0, p); path = rest.substr(p); } else host = rest;
            size_t colon = host.find(L':'); if (colon != std::wstring::npos) host = host.substr(0, colon);
            bool local = host == L"127.0.0.1" || host == L"localhost";
            if (local && (path == L"/ocrp" || path == L"/ocrp/")) { ShowReader(url); args->put_Handled(TRUE); }
            else if (scheme == L"http" || scheme == L"https") {
                args->put_Handled(TRUE);
                ShellExecuteW(nullptr, L"open", url.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
            }
        }), &w->newWindowToken);
    // Downloads (export zip, Markdown notes): ask where to save, then let WebView2 write the file.
    ICoreWebView2_4* w4 = nullptr;
    if (SUCCEEDED(w->web->QueryInterface(IID_ICoreWebView2_4, (void**)&w4)) && w4) {
        w4->add_DownloadStarting(
            new DownloadStartingHandler([w](ICoreWebView2*, ICoreWebView2DownloadStartingEventArgs* args) {
                LPWSTR preset = nullptr;
                wchar_t out[MAX_PATH] = L"", initial[MAX_PATH] = L"";
                if (SUCCEEDED(args->get_ResultFilePath(&preset)) && preset) {  // WebView2's default under Downloads
                    wcsncpy_s(out, preset, MAX_PATH - 1);
                    wcsncpy_s(initial, preset, MAX_PATH - 1);
                    CoTaskMemFree(preset);
                }
                wchar_t* slash = wcsrchr(initial, L'\\'); if (slash) *slash = 0;
                OPENFILENAMEW ofn = {}; ofn.lStructSize = sizeof(ofn);
                ofn.hwndOwner = w->hwnd;
                ofn.lpstrFile = out; ofn.nMaxFile = MAX_PATH;
                ofn.lpstrInitialDir = initial[0] ? initial : nullptr;
                ofn.Flags = OFN_OVERWRITEPROMPT | OFN_NOCHANGEDIR | OFN_PATHMUSTEXIST;
                if (out[0] && GetSaveFileNameW(&ofn)) { args->put_ResultFilePath(out); args->put_Handled(TRUE); }
                else args->put_Cancel(TRUE);  // cancelled (or no name): nothing is downloaded
            }), &w->downloadToken);
        w4->Release();
    }
    // The reader window's title follows the document (ocrp — <file>).
    w->web->add_DocumentTitleChanged(
        new DocumentTitleChangedHandler([w](ICoreWebView2* web) {
            if (w->kind != KindReader) return;
            LPWSTR title = nullptr;
            if (SUCCEEDED(web->get_DocumentTitle(&title)) && title) {
                SetWindowTextW(w->hwnd, title);
                CoTaskMemFree(title);
            }
        }), &w->titleToken);
}

static void ShowLibrary() {
    if (!g_lib.hwnd) return;
    if (!g_lib.web) EnsureWebView(&g_lib, BaseUrl() + L"/");
    ShowWindow(g_lib.hwnd, SW_SHOW);
    if (g_lib.controller) g_lib.controller->put_IsVisible(TRUE);
    SetForegroundWindow(g_lib.hwnd);
}
static void ShowReader(const std::wstring& url) {
    if (!g_reader.hwnd) return;
    EnsureWebView(&g_reader, url.empty() ? BaseUrl() + L"/ocrp/" : url);
    ShowWindow(g_reader.hwnd, SW_SHOW);
    if (g_reader.controller) g_reader.controller->put_IsVisible(TRUE);
    SetForegroundWindow(g_reader.hwnd);
}

// ---------- tray ----------
static void BuildTrayMenu(HWND hwnd) {
    HMENU menu = CreatePopupMenu();
    AppendMenuW(menu, MF_STRING, IDM_TRAY_LIB, L"Open Library");
    AppendMenuW(menu, MF_STRING, IDM_TRAY_READER, L"Open Reader");
    AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(menu, MF_STRING, IDM_TRAY_FOLDER, L"Show ~/.zotlet");
    AppendMenuW(menu, MF_STRING, IDM_TRAY_LOG, L"View Log");
    AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(menu, MF_STRING, IDM_TRAY_QUIT, L"Quit zotlet");
    POINT p; GetCursorPos(&p);
    SetForegroundWindow(hwnd);  // the menu closes when the user clicks elsewhere
    TrackPopupMenu(menu, TPM_RIGHTBUTTON | TPM_RETURNCMD, p.x, p.y, 0, hwnd, nullptr);
    DestroyMenu(menu);
}

// ---------- quit: the reader saves what it can before the server stops ----------
static UINT_PTR g_quitTimer = 0;
static int g_pendingFlush = 0;
static void FinishQuit() {
    if (g_quitTimer && g_lib.hwnd) { KillTimer(g_lib.hwnd, 1); g_quitTimer = 0; }
    if (g_tray.hWnd) { Shell_NotifyIconW(NIM_DELETE, &g_tray); g_tray.hWnd = nullptr; }
    SaveBounds(&g_lib); SaveBounds(&g_reader);
    StopServer();
    PostQuitMessage(0);
}
static void BeginQuit() {
    if (g_terminating) return;
    g_terminating = true;
    Log(L"quit: flushing unsaved notes");
    WindowInfo* views[2] = { &g_lib, &g_reader };
    for (WindowInfo* w : views) {
        if (!w->web) continue;
        ++g_pendingFlush;
        w->web->ExecuteScript(
            L"(async () => { if (window.__zotletFlush) await window.__zotletFlush(); return 1 })()",
            new ScriptCompletedHandler([](HRESULT, LPCWSTR) { if (--g_pendingFlush <= 0) FinishQuit(); }));
    }
    if (g_pendingFlush <= 0) FinishQuit();
    else g_quitTimer = SetTimer(g_lib.hwnd, 1, 2500, nullptr);  // a frozen page must not block quit
}
/// Windows is shutting down or the user signed out: the process goes away right after WM_ENDSESSION, so the
/// flush runs with its own bounded wait here instead of on the message loop.
static bool FlushSynchronously(DWORD budgetMs) {
    ULONGLONG deadline = GetTickCount64() + budgetMs;
    g_pendingFlush = 0;
    WindowInfo* views[2] = { &g_lib, &g_reader };
    for (WindowInfo* w : views) {
        if (!w->web) continue;
        ++g_pendingFlush;
        w->web->ExecuteScript(L"(async () => { if (window.__zotletFlush) await window.__zotletFlush(); return 1 })()",
            new ScriptCompletedHandler([](HRESULT, LPCWSTR) { --g_pendingFlush; }));
    }
    MSG msg;
    while (g_pendingFlush > 0 && GetTickCount64() < deadline) {
        while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) { TranslateMessage(&msg); DispatchMessageW(&msg); }
        Sleep(15);
    }
    return g_pendingFlush <= 0;
}

// ---------- window proc ----------
static std::wstring BaseTitle(Kind kind) { return kind == KindLibrary ? L"zotlet" : L"Reader"; }
static WINDOWPLACEMENT g_beforeFull[2] = {};
static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    WindowInfo* w = (WindowInfo*)GetWindowLongPtrW(hwnd, GWLP_USERDATA);
    switch (msg) {
        case WM_SIZE:
            if (w && w->controller && wp != SIZE_MINIMIZED) { RECT rc; GetClientRect(hwnd, &rc); w->controller->put_Bounds(rc); }
            return 0;
        case WM_SETFOCUS:
            if (w && w->controller) w->controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            return 0;
        case WM_CLOSE:
            // Hiding keeps Word (ZoteroMessageWindow) and WPS (127.0.0.1:23119) citations alive in the background.
            if (!g_terminating) { SaveBounds(w); ShowWindow(hwnd, SW_HIDE); if (w && w->controller) w->controller->put_IsVisible(FALSE); return 0; }
            break;
        case WM_TIMER:
            if (wp == 1) { Log(L"quit: flush timed out after 2.5 s"); FinishQuit(); }
            return 0;
        case TRAY_MSG:
            // NOTIFYICON_VERSION_4: the event is LOWORD(lParam), the icon id HIWORD(lParam)
            if (LOWORD(lp) == NIN_SELECT || LOWORD(lp) == NIN_KEYSELECT || LOWORD(lp) == WM_LBUTTONDBLCLK) ShowLibrary();
            else if (LOWORD(lp) == WM_CONTEXTMENU) BuildTrayMenu(hwnd);
            return 0;
        case WM_COMMAND: {
            int id = LOWORD(wp);
            switch (id) {
                case IDM_FILE_LIB: case IDM_TRAY_LIB: ShowLibrary(); return 0;
                case IDM_FILE_READER: case IDM_TRAY_READER: ShowReader(std::wstring()); return 0;
                case IDM_FILE_CLOSE: PostMessageW(hwnd, WM_CLOSE, 0, 0); return 0;
                case IDM_FILE_QUIT: case IDM_TRAY_QUIT: BeginQuit(); return 0;
                case IDM_VIEW_RELOAD: if (w && w->web) w->web->Reload(); return 0;
                case IDM_HELP_ABOUT: ShowLibrary(); if (g_lib.web) g_lib.web->ExecuteScript(L"document.getElementById('btn-about')?.click()", nullptr); return 0;
                case IDM_TRAY_FOLDER: ShellExecuteW(nullptr, L"open", ZotletHome().c_str(), nullptr, nullptr, SW_SHOWNORMAL); return 0;
                case IDM_TRAY_LOG: ShellExecuteW(nullptr, L"open", (ZotletHome() + L"\\zotlet.log").c_str(), nullptr, nullptr, SW_SHOWNORMAL); return 0;
                case IDM_VIEW_FULL: {
                    if (!w) return 0;
                    int slot = w->kind == KindLibrary ? 0 : 1;
                    DWORD style = (DWORD)GetWindowLongPtrW(hwnd, GWL_STYLE);
                    if (style & WS_OVERLAPPEDWINDOW) {
                        g_beforeFull[slot].length = sizeof(WINDOWPLACEMENT); GetWindowPlacement(hwnd, &g_beforeFull[slot]);
                        MONITORINFO mi = { sizeof(mi) }; GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY), &mi);
                        SetWindowLongPtrW(hwnd, GWL_STYLE, style & ~WS_OVERLAPPEDWINDOW);
                        SetWindowPos(hwnd, HWND_TOP, mi.rcMonitor.left, mi.rcMonitor.top, mi.rcMonitor.right - mi.rcMonitor.left, mi.rcMonitor.bottom - mi.rcMonitor.top, SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
                    } else {
                        SetWindowLongPtrW(hwnd, GWL_STYLE, style | WS_OVERLAPPEDWINDOW);
                        SetWindowPlacement(hwnd, &g_beforeFull[slot]);
                        SetWindowPos(hwnd, nullptr, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
                    }
                    return 0;
                }
            }
            return 0;
        }
        case WM_QUERYENDSESSION:
            return TRUE;  // allowed; the flush runs in WM_ENDSESSION, which is the last message we get
        case WM_ENDSESSION:
            if (wp) { g_terminating = true; FlushSynchronously(2000); SaveBounds(&g_lib); SaveBounds(&g_reader); StopServer(); }
            return TRUE;
        case WM_DESTROY:
            // a destroyed window's handle is no longer valid: nothing may read its rectangle afterwards
            if (w && w->hwnd == hwnd) { w->hwnd = nullptr; w->web = nullptr; w->controller = nullptr; }
            return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static HWND MakeWindow(Kind kind) {
    const wchar_t* cls = kind == KindLibrary ? CLASS_LIB : CLASS_READER;
    HINSTANCE hInst = GetModuleHandleW(nullptr);
    WNDCLASSEXW wc = { sizeof(wc) };
    wc.lpfnWndProc = WndProc;
    wc.hInstance = hInst;
    wc.hIcon = LoadIconW(hInst, MAKEINTRESOURCEW(IDI_APPICON));
    wc.hIconSm = nullptr;  // the system picks the right small size from the multi-size .ico
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = (HBRUSH)GetStockObject(WHITE_BRUSH);
    wc.lpszClassName = cls;
    RegisterClassExW(&wc);
    int defW = kind == KindLibrary ? 1120 : 1280, defH = kind == KindLibrary ? 740 : 860;
    HDC dc = GetDC(nullptr);
    int dpi = GetDeviceCaps(dc, LOGPIXELSX); ReleaseDC(nullptr, dc);
    RECT saved = LoadBounds(kind);
    bool have = saved.right > 200 && saved.bottom > 200;
    int w = have ? saved.right : MulDiv(defW, dpi, 96);  // saved .w/.h, else the default at this DPI
    int h = have ? saved.bottom : MulDiv(defH, dpi, 96);
    int x = have ? saved.left : (GetSystemMetrics(SM_CXSCREEN) - w) / 2;
    int y = have ? saved.top : (GetSystemMetrics(SM_CYSCREEN) - h) / 2;
    RECT work; SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
    if (x + w > work.right || x < work.left) x = work.left + 40;  // off-screen (another monitor): bring it back
    if (y + h > work.bottom || y < work.top) y = work.top + 40;
    WindowInfo* info = kind == KindLibrary ? &g_lib : &g_reader;
    info->kind = kind;
    HWND hwnd = CreateWindowExW(0, cls, BaseTitle(kind).c_str(), WS_OVERLAPPEDWINDOW, x, y, w, h, nullptr, nullptr, hInst, nullptr);
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, (LONG_PTR)info);
    info->hwnd = hwnd;
    HMENU menu = CreateMenu();
    HMENU file = CreatePopupMenu();
    AppendMenuW(file, MF_STRING, IDM_FILE_LIB, L"Library\tCtrl+1");
    AppendMenuW(file, MF_STRING, IDM_FILE_READER, L"Reader\tCtrl+2");
    AppendMenuW(file, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(file, MF_STRING, IDM_FILE_CLOSE, L"Close Window\tCtrl+W");
    AppendMenuW(file, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(file, MF_STRING, IDM_FILE_QUIT, L"Quit zotlet\tCtrl+Q");
    AppendMenuW(menu, MF_POPUP, (UINT_PTR)file, L"File");
    HMENU view = CreatePopupMenu();
    AppendMenuW(view, MF_STRING, IDM_VIEW_RELOAD, L"Reload\tCtrl+R");
    AppendMenuW(view, MF_STRING, IDM_VIEW_FULL, L"Toggle Full Screen\tF11");
    AppendMenuW(menu, MF_POPUP, (UINT_PTR)view, L"View");
    HMENU help = CreatePopupMenu();
    AppendMenuW(help, MF_STRING, IDM_HELP_ABOUT, L"About zotlet");
    AppendMenuW(menu, MF_POPUP, (UINT_PTR)help, L"Help");
    SetMenu(hwnd, menu);
    return hwnd;
}

static void BuildAccelerators() {
    ACCEL a[] = {
        { FCONTROL | FVIRTKEY, '1', IDM_FILE_LIB }, { FCONTROL | FVIRTKEY, '2', IDM_FILE_READER },
        { FCONTROL | FVIRTKEY, 'W', IDM_FILE_CLOSE }, { FCONTROL | FVIRTKEY, 'Q', IDM_FILE_QUIT },
        { FCONTROL | FVIRTKEY, 'R', IDM_VIEW_RELOAD }, { FVIRTKEY, VK_F5, IDM_VIEW_RELOAD },
        { FVIRTKEY, VK_F11, IDM_VIEW_FULL },
    };
    g_accel = CreateAcceleratorTableW(a, 7);
}

// ---------- entry ----------
typedef HRESULT (__stdcall *CreateEnvFn)(PCWSTR, PCWSTR, ICoreWebView2EnvironmentOptions*, ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*);

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE, LPWSTR, int show) {
    // WebView2 needs a Single-Threaded Apartment on its UI thread, and OLE (not just COM) is what drag-and-drop
    // of PDFs onto the pages uses; both come from OleInitialize.
    HRESULT oleHr = OleInitialize(nullptr);
    if (FAILED(oleHr)) { Log(L"shell: OleInitialize failed (" + Hex(oleHr) + L")"); MessageBoxW(nullptr, (L"zotlet could not initialize OLE (" + Hex(oleHr) + L").").c_str(), L"zotlet", MB_ICONERROR); return 1; }
    InitializeCriticalSection(&g_logLock);
    HANDLE mutex = CreateMutexW(nullptr, TRUE, APP_MUTEX);
    if (mutex && GetLastError() == ERROR_ALREADY_EXISTS) {
        // a second launch: bring the running shell back instead of a second UI
        HWND lib = FindWindowW(CLASS_LIB, nullptr);
        if (lib) { ShowWindow(lib, SW_SHOW); SetForegroundWindow(lib); }
        OleUninitialize();
        return 0;
    }
    Log(L"Zotlet shell starting");
    if (!StartServer()) { StopServer(); MessageBoxW(nullptr, L"zotlet could not start its server. See ~/.zotlet/zotlet.log.", L"zotlet", MB_ICONERROR); OleUninitialize(); return 1; }
    g_lib.kind = KindLibrary; g_reader.kind = KindReader;
    MakeWindow(KindLibrary);
    MakeWindow(KindReader);
    BuildAccelerators();
    g_tray.cbSize = sizeof(g_tray);
    g_tray.hWnd = g_lib.hwnd;
    g_tray.uID = 1;
    g_tray.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
    g_tray.uCallbackMessage = TRAY_MSG;
    g_tray.hIcon = LoadIconW(hInst, MAKEINTRESOURCEW(IDI_APPICON));
    lstrcpynW(g_tray.szTip, L"zotlet", 128);
    Shell_NotifyIconW(NIM_ADD, &g_tray);
    g_tray.uVersion = NOTIFYICON_VERSION_4;  // left click / double click / context menu as separate events
    Shell_NotifyIconW(NIM_SETVERSION, &g_tray);

    // One shared environment (one user data folder) so both windows share the profile and BroadcastChannel works.
    std::wstring data;
    wchar_t local[MAX_PATH]; DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", local, MAX_PATH);
    if (n > 0 && n < MAX_PATH) { data = std::wstring(local) + L"\\zotlet\\WebView2"; CreateDirectoryW((std::wstring(local) + L"\\zotlet").c_str(), nullptr); }
    else data = ExeDir() + L"\\WebView2";
    HMODULE loader = LoadLibraryW((ExeDir() + L"\\WebView2Loader.dll").c_str());
    CreateEnvFn createEnv = loader ? (CreateEnvFn)GetProcAddress(loader, "CreateCoreWebView2EnvironmentWithOptions") : nullptr;
    if (!createEnv) {
        MessageBoxW(nullptr, L"WebView2Loader.dll is missing or not a WebView2 loader. Reinstall zotlet.", L"zotlet", MB_ICONERROR);
        StopServer();
        OleUninitialize();
        return 1;
    }
    // A fixed-version runtime next to the exe (<exeDir>\webview2) wins over the system's Evergreen one when present.
    std::wstring fixed = ExeDir() + L"\\webview2";
    DWORD fixedAttrs = GetFileAttributesW(fixed.c_str());
    bool fixedVersion = fixedAttrs != INVALID_FILE_ATTRIBUTES && (fixedAttrs & FILE_ATTRIBUTE_DIRECTORY);
    bool envReady = false, envFailed = false;
    HRESULT cbHr = S_OK;
    HRESULT callHr = createEnv(fixedVersion ? fixed.c_str() : nullptr, data.c_str(), nullptr,
        new EnvCompletedHandler([&](HRESULT hr, ICoreWebView2Environment* env) {
            cbHr = hr;
            if (FAILED(hr) || !env) { envFailed = true; return; }
            g_env = env; env->AddRef(); envReady = true;
        }));
    if (FAILED(callHr)) cbHr = callHr;  // rejected before a callback: do not wait for one
    // The environment is created asynchronously on this thread's message loop (only a synchronous failure above
    // returns without a callback): pump until the handler has run.
    MSG msg;
    while (SUCCEEDED(callHr) && !envReady && !envFailed && GetMessageW(&msg, nullptr, 0, 0) > 0) { TranslateMessage(&msg); DispatchMessageW(&msg); }
    if (SUCCEEDED(callHr) && !envReady && !envFailed) { cbHr = HRESULT_FROM_WIN32(ERROR_TIMEOUT); envFailed = true; }  // WM_QUIT before the answer
    if (envFailed) {
        Log(L"webview: could not create the environment (" + Hex(cbHr) + L"), runtime: " + (fixedVersion ? fixed : L"(Evergreen)") + L", data: " + data);
        if (cbHr == HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND)) {
            // 0x80070002: no WebView2 runtime at all — the only case that is really "not installed"
            Log(L"webview: the Microsoft Edge WebView2 runtime is not installed");
            if (MessageBoxW(nullptr, L"zotlet needs the Microsoft Edge WebView2 runtime, which is not installed on this computer.\n\nOpen Microsoft's download page now?", L"zotlet", MB_ICONINFORMATION | MB_YESNO) == IDYES)
                ShellExecuteW(nullptr, L"open", L"https://go.microsoft.com/fwlink/p/?LinkId=2124703", nullptr, nullptr, SW_SHOWNORMAL);
        } else {
            std::wstring text = L"zotlet could not start its web view (WebView2), error " + Hex(cbHr) +
                L".\n\nThe WebView2 runtime may be installed but unusable (its user data folder, permissions, or the runtime itself). See ~/.zotlet/zotlet.log.";
            if (MessageBoxW(nullptr, text.c_str(), L"zotlet", MB_ICONERROR | MB_YESNO) == IDYES)
                ShellExecuteW(nullptr, L"open", L"https://go.microsoft.com/fwlink/p/?LinkId=2124703", nullptr, nullptr, SW_SHOWNORMAL);
        }
        StopServer();
        OleUninitialize();
        return 1;
    }
    EnsureWebView(&g_lib, BaseUrl() + L"/");
    ShowWindow(g_lib.hwnd, show);
    for (;;) {
        BOOL got = GetMessageW(&msg, nullptr, 0, 0);
        if (got <= 0) break;  // WM_QUIT (0) or an error (-1): either way the loop is over
        // Only the top-level window that owns the focused control handles the shortcuts (Ctrl+W closes that
        // one, F11 that one). WebView2's own HWNDs are grandchildren of our windows, so walk up to the root.
        if (msg.hwnd) {
            HWND root = GetAncestor(msg.hwnd, GA_ROOT);
            if ((root == g_lib.hwnd || root == g_reader.hwnd) && TranslateAcceleratorW(root, g_accel, &msg)) continue;
        }
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    StopServer();
    OleUninitialize();
    return (int)msg.wParam;
}
