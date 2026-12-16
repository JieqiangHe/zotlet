// Zotlet.exe — a thin native shell around zotlet's own HTTP server (Java) and its two pages (the library and
// the ocrp reader) in Microsoft Edge WebView2. No third-party code beyond the WebView2 loader DLL.
// One file, built for x64 and arm64 with: zig c++ -std=c++17 -O2 -DNDEBUG -DUNICODE -D_UNICODE
//   -target x86_64-windows-gnu|aarch64-windows-gnu -mwindows -municode -static
// Behaviour mirrors macos/ZotletApp.swift: two windows, a [z] tray icon, downloads through a Save dialog,
// and a quit handshake that lets the reader flush unsaved notes into its PDFs before the server stops.
// ⌘S/⌘O/⌘F (Ctrl+S/O/F here) are deliberately NOT handled: the pages own them.
#include <windows.h>
#include "EventToken.h"
#include "WebView2.h"
#include <shellapi.h>
#include <winhttp.h>
#include <commdlg.h>
#include <shlwapi.h>
#include <io.h>
#include <stdio.h>
#include <string>
#include <functional>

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

// WebView2 interface IIDs come from WebView2.h itself (declared __declspec(selectany)); mingw has no
// __uuidof, so nothing is needed here beyond the header. EventRegistrationToken comes from
// windows/include/EventToken.h, included above before WebView2.h.

// ---------- small helpers ----------
static std::wstring Utf8To16(const std::string& s) {
    if (s.empty()) return std::wstring();
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    std::wstring w(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), &w[0], n);
    return w;
}
static std::string Utf16To8(const std::wstring& w) {
    if (w.empty()) return std::string();
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    std::string s(n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), &s[0], n, nullptr, nullptr);
    return s;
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
static FILE* g_log = nullptr;
static CRITICAL_SECTION g_logLock;
static void Log(const std::wstring& text) {
    EnterCriticalSection(&g_logLock);
    if (!g_log) { _wfopen_s(&g_log, (ZotletHome() + L"\\zotlet.log").c_str(), L"a, ccs=UTF-8"); }
    if (g_log) { SYSTEMTIME t; GetLocalTime(&t);
        fwprintf(g_log, L"[%04u-%02u-%02u %02u:%02u:%02u] %s\n", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, text.c_str());
        fflush(g_log); }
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

// ---------- the server: one child JVM, or one that is already running ----------
static HANDLE g_job = nullptr;
static HANDLE g_child = nullptr;
static HANDLE g_childPipe = nullptr;
static CRITICAL_SECTION g_outLock;
static std::string g_childOutput;
static bool g_ownsServer = false;
static int g_port = DEFAULT_PORT;

static void StopServer() {
    if (!g_ownsServer) return;
    if (g_job) { TerminateJobObject(g_job, 0); CloseHandle(g_job); g_job = nullptr; }
    if (g_child) { CloseHandle(g_child); g_child = nullptr; }
}
/// Slices of the printed URL: "zotlet · http://127.0.0.1:<port>/  <version>".
static int PortFromOutput() {
    const std::string marker = "zotlet \xC2\xB7 http://127.0.0.1:";
    size_t p = g_childOutput.rfind(marker);
    if (p == std::string::npos) return 0;
    p += marker.size();
    int n = 0;
    while (p < g_childOutput.size() && g_childOutput[p] >= '0' && g_childOutput[p] <= '9') { n = n * 10 + (g_childOutput[p] - '0'); ++p; }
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
    while (g_childPipe && ReadFile(g_childPipe, buf, sizeof(buf), &read, nullptr) && read) {
        EnterCriticalSection(&g_outLock); g_childOutput.append(buf, read); std::string chunk(buf, read); LeaveCriticalSection(&g_outLock);
        Log(Utf8To16(chunk));
    }
    return 0;
}
/// Starts the server if needed; blocks until /api/ping answers (up to 30 s).
static bool StartServer() {
    InitializeCriticalSectionAndSpinCount(&g_outLock, 0x400);
    if (Ping(DEFAULT_PORT)) { g_port = DEFAULT_PORT; g_ownsServer = false; Log(L"server: zotlet is already running on port 23121, using it"); return true; }
    if (PortBusy(DEFAULT_PORT)) g_port = 0;  // another program holds 23121: Java picks a free port
    std::wstring exe = ExeDir();
    std::wstring java = exe + L"\\jre\\bin\\java.exe";
    if (GetFileAttributesW(java.c_str()) == INVALID_FILE_ATTRIBUTES) java = L"java.exe";  // a build without a bundled runtime
    std::wstring jar = exe + L"\\app\\lib\\zotlet.jar";
    std::wstring args = L"\"" + java + L"\" -Dzotlet.home=" + exe + L"\\app -jar \"" + jar + L"\" web --port " + std::to_wstring(g_port);
    SECURITY_ATTRIBUTES sa = { sizeof(sa), nullptr, TRUE };
    HANDLE outRead = nullptr, outWrite = nullptr;
    if (!CreatePipe(&outRead, &outWrite, &sa, 0)) { Log(L"server: could not create the output pipe"); return false; }
    SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);
    STARTUPINFOW si = { sizeof(si) };
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    si.hStdOutput = outWrite; si.hStdError = outWrite; si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    PROCESS_INFORMATION pi = {};
    std::wstring cwd = exe + L"\\app";
    SetEnvironmentVariableW(L"ZOTLET_NO_BROWSER", L"1");  // never --open: the window is here
    if (!CreateProcessW(nullptr, &args[0], nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, cwd.c_str(), &si, &pi)) {
        Log(L"server: could not start Java (error " + std::to_wstring(GetLastError()) + L")");
        CloseHandle(outRead); CloseHandle(outWrite);
        return false;
    }
    CloseHandle(pi.hThread);
    CloseHandle(outWrite);
    g_child = pi.hProcess;
    g_childPipe = outRead;
    CreateThread(nullptr, 0, ReadChildOutput, nullptr, 0, nullptr);
    g_ownsServer = true;
    g_job = CreateJobObjectW(nullptr, nullptr);
    if (g_job) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = {};
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(g_job, JobObjectExtendedLimitInformation, &info, sizeof(info));
        AssignProcessToJobObject(g_job, pi.hProcess);  // java.exe (and word-win.ps1's powershell) die with Zotlet.exe
    }
    for (int i = 0; i < 150; ++i) {
        Sleep(200);
        EnterCriticalSection(&g_outLock);
        if (g_port == 0) { int n = PortFromOutput(); if (n > 0) g_port = n; }
        LeaveCriticalSection(&g_outLock);
        if (g_port > 0 && Ping(g_port)) { Log((L"server: started on port " + std::to_wstring(g_port)).c_str()); return true; }
        if (WaitForSingleObject(pi.hProcess, 0) == WAIT_OBJECT_0) { Log(L"server: Java exited"); return false; }
    }
    Log(L"server: no answer within 30 s");
    return false;
}

// ---------- a small COM callback helper (no wrl.h in mingw) ----------
template <typename I>
class ComBase : public I {
    ULONG ref_ = 1;
    IID iid_;
protected:
    explicit ComBase(const IID& iid) : iid_(iid) {}
    virtual ~ComBase() = default;
public:
    // `override` is only checked at instantiation here, and the MIDL structs carry no virtual
    // destructor, so the three IUnknown methods are written without it.
    STDMETHODIMP QueryInterface(REFIID riid, void** out) {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (riid == IID_IUnknown || riid == iid_) { *out = static_cast<I*>(this); AddRef(); return S_OK; }
        return E_NOINTERFACE;
    }
    STDMETHODIMP_(ULONG) AddRef() { return InterlockedIncrement(&ref_); }
    STDMETHODIMP_(ULONG) Release() { ULONG r = InterlockedDecrement(&ref_); if (!r) delete this; return r; }
};
template <typename F>
class EnvCompletedHandler final : public ComBase<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler> {
public:
    F f;
    explicit EnvCompletedHandler(F&& g) : ComBase(IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(HRESULT hr, ICoreWebView2Environment* env) override { f(hr, env); return S_OK; }
};
template <typename F>
class ControllerCompletedHandler final : public ComBase<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler> {
public:
    F f;
    explicit ControllerCompletedHandler(F&& g) : ComBase(IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(HRESULT hr, ICoreWebView2Controller* controller) override { f(hr, controller); return S_OK; }
};
template <typename F>
class ScriptCompletedHandler final : public ComBase<ICoreWebView2ExecuteScriptCompletedHandler> {
public:
    F f;
    explicit ScriptCompletedHandler(F&& g) : ComBase(IID_ICoreWebView2ExecuteScriptCompletedHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(HRESULT hr, LPCWSTR resultJson) override { f(hr, resultJson); return S_OK; }
};
template <typename F>
class NewWindowRequestedHandler final : public ComBase<ICoreWebView2NewWindowRequestedEventHandler> {
public:
    F f;
    explicit NewWindowRequestedHandler(F&& g) : ComBase(IID_ICoreWebView2NewWindowRequestedEventHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(ICoreWebView2* sender, ICoreWebView2NewWindowRequestedEventArgs* args) override { f(sender, args); return S_OK; }
};
template <typename F>
class DownloadStartingHandler final : public ComBase<ICoreWebView2DownloadStartingEventHandler> {
public:
    F f;
    explicit DownloadStartingHandler(F&& g) : ComBase(IID_ICoreWebView2DownloadStartingEventHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(ICoreWebView2* sender, ICoreWebView2DownloadStartingEventArgs* args) override { f(sender, args); return S_OK; }
};
template <typename F>
class DocumentTitleChangedHandler final : public ComBase<ICoreWebView2DocumentTitleChangedEventHandler> {
public:
    F f;
    explicit DocumentTitleChangedHandler(F&& g) : ComBase(IID_ICoreWebView2DocumentTitleChangedEventHandler), f(std::move(g)) {}
    STDMETHODIMP Invoke(ICoreWebView2* sender, IUnknown* args) override { f(sender); return S_OK; }
};

// ---------- windows, webviews ----------
enum Kind { KindLibrary, KindReader };
struct WindowInfo {
    Kind kind;
    HWND hwnd = nullptr;
    ICoreWebView2Controller* controller = nullptr;
    ICoreWebView2* web = nullptr;
    EventRegistrationToken newWindowToken{}, downloadToken{}, titleToken{};
};
static WindowInfo g_lib, g_reader;
static ICoreWebView2Environment* g_env = nullptr;
static bool g_terminating = false;
static NOTIFYICONDATAW g_tray = {};
static HACCEL g_accel = nullptr;
static std::wstring g_url(L"http://127.0.0.1:23121/");
static void UpdatePortUrl() { g_url = L"http://127.0.0.1:" + std::to_wstring(g_port) + L"/"; }

/// The saved window rectangle (HKCU\Software\zotlet), or a zero rect when none is stored yet.
static RECT LoadBounds(Kind kind) {
    RECT r = { 0, 0, 0, 0 };
    wchar_t names[4][16];
    wsprintfW(names[0], L"%ls.x", kind == KindLibrary ? L"lib" : L"reader");
    wsprintfW(names[1], L"%ls.y", kind == KindLibrary ? L"lib" : L"reader");
    wsprintfW(names[2], L"%ls.w", kind == KindLibrary ? L"lib" : L"reader");
    wsprintfW(names[3], L"%ls.h", kind == KindLibrary ? L"lib" : L"reader");
    bool ok = true;
    for (int i = 0; i < 4; ++i) {
        DWORD v = 0, cb = sizeof(v), type = 0;
        if (RegGetValueW(HKEY_CURRENT_USER, L"Software\\zotlet", names[i], RRF_RT_REG_DWORD, &type, &v, &cb) != ERROR_SUCCESS) ok = false;
        else (&r.left)[i] = (LONG)v;
    }
    if (!ok || r.right - r.left < 200 || r.bottom - r.top < 200) { r.left = r.top = r.right = r.bottom = 0; }
    return r;
}
static void SaveBounds(WindowInfo* w) {
    RECT r; GetWindowRect(w->hwnd, &r);
    HKEY key;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, L"Software\\zotlet", 0, nullptr, 0, KEY_WRITE, nullptr, &key, nullptr) == ERROR_SUCCESS) {
        std::wstring pfx = w->kind == KindLibrary ? L"lib" : L"reader";
        auto set = [&](const wchar_t* name, DWORD v) { RegSetValueExW(key, name, 0, REG_DWORD, (const BYTE*)&v, sizeof(v)); };
        std::wstring n = pfx + L".x"; set(n.c_str(), r.left);
        n = pfx + L".y"; set(n.c_str(), r.top);
        n = pfx + L".w"; set(n.c_str(), r.right - r.left);
        n = pfx + L".h"; set(n.c_str(), r.bottom - r.top);
        RegCloseKey(key);
    }
}
static void ShowLibrary();
static void ShowReader(const std::wstring& url);
static LRESULT CALLBACK WndProc(HWND, UINT, WPARAM, LPARAM);
static void BeginQuit();
static void WireEvents(WindowInfo* w);

static bool CreateWebView(WindowInfo* w) {
    if (!g_env || !w->hwnd) return false;
    g_env->CreateCoreWebView2Controller(w->hwnd,
        new ControllerCompletedHandler([w](HRESULT hr, ICoreWebView2Controller* controller) {
            if (FAILED(hr) || !controller) { Log(L"webview: could not create the controller"); return; }
            w->controller = controller;
            controller->get_CoreWebView2(&w->web);
            RECT rc; GetClientRect(w->hwnd, &rc);
            controller->put_Bounds(rc);
            WireEvents(w);
        }));
    return true;
}
static void WireEvents(WindowInfo* w) {
    if (!w->web) return;
    // New windows: /ocrp goes to the one Reader window, anything http(s) to the default browser.
    w->web->add_NewWindowRequested(
        new NewWindowRequestedHandler([w](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) {
            LPWSTR uri = nullptr;
            if (FAILED(args->get_Uri(&uri)) || !uri) return;
            std::wstring url(uri); CoTaskMemFree(uri);
            // no wininet here: split scheme://host[:port]/path by hand
            std::wstring rest = url, scheme, host, path;
            size_t p = rest.find(L"://");
            if (p != std::wstring::npos) { scheme = rest.substr(0, p); rest = rest.substr(p + 3); }
            p = rest.find(L'/');
            if (p != std::wstring::npos) { host = rest.substr(0, p); path = rest.substr(p); } else host = rest;
            size_t colon = host.find(L':'); if (colon != std::wstring::npos) host = host.substr(0, colon);
            bool local = wcscmp(host.c_str(), L"127.0.0.1") == 0 || wcscmp(host.c_str(), L"localhost") == 0;
            if (local && (path == L"/ocrp" || path == L"/ocrp/")) {
                std::wstring full = L"http://127.0.0.1:" + std::to_wstring(g_port) + path;
                ShowReader(full);
                args->put_Handled(TRUE);
            } else if (scheme == L"http" || scheme == L"https") {
                ShellExecuteW(nullptr, L"open", url.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
                args->put_Handled(TRUE);
            }
        }), &w->newWindowToken);
    // Downloads (export zip, Markdown notes): ask where to save, then let WebView2 write the file.
    ICoreWebView2_4* w4 = nullptr;
    if (SUCCEEDED(w->web->QueryInterface(IID_ICoreWebView2_4, (void**)&w4)) && w4) {
        w4->add_DownloadStarting(
            new DownloadStartingHandler([](ICoreWebView2*, ICoreWebView2DownloadStartingEventArgs* args) {
                LPWSTR preset = nullptr;
                wchar_t out[MAX_PATH] = L"", initial[MAX_PATH] = L"";
                if (SUCCEEDED(args->get_ResultFilePath(&preset)) && preset) {  // the default destination under Downloads
                    wcsncpy_s(out, preset, MAX_PATH - 1);
                    wcsncpy_s(initial, preset, MAX_PATH - 1);
                    CoTaskMemFree(preset);
                }
                wchar_t* slash = wcsrchr(initial, L'\\'); if (slash) *slash = 0;
                OPENFILENAMEW ofn = { sizeof(ofn) };
                ofn.lpstrFile = out; ofn.nMaxFile = MAX_PATH;
                ofn.lpstrInitialDir = initial[0] ? initial : nullptr;
                ofn.Flags = OFN_OVERWRITEPROMPT | OFN_NOCHANGEDIR;
                if (GetSaveFileNameW(&ofn)) { args->put_ResultFilePath(out); args->put_Handled(TRUE); }
                else args->put_Cancel(TRUE);  // cancelled: nothing is downloaded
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
    if (w->kind == KindLibrary) SetWindowTextW(w->hwnd, L"zotlet");
}

static void ShowLibrary() {
    if (!g_lib.hwnd) return;
    if (!g_lib.web && !CreateWebView(&g_lib)) {}
    if (g_lib.web && !g_lib.controller) {}
    ShowWindow(g_lib.hwnd, SW_SHOW);
    if (g_lib.controller) g_lib.controller->put_IsVisible(TRUE);
    SetForegroundWindow(g_lib.hwnd);
}
static void ShowReader(const std::wstring& url) {
    if (!g_reader.hwnd) return;
    if (!g_reader.web) CreateWebView(&g_reader);
    if (g_reader.web && !url.empty()) g_reader.web->Navigate(url.c_str());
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
    SetForegroundWindow(hwnd);  // the menu must be dismissed on the first click elsewhere
    TrackPopupMenu(menu, TPM_RIGHTBUTTON, p.x, p.y, 0, hwnd, nullptr);
    DestroyMenu(menu);
}

// ---------- quit: the reader saves what it can before the server stops ----------
static UINT_PTR g_quitTimer = 0;
static int g_pendingFlush = 0;
static void FinishQuit() {
    if (g_quitTimer) { KillTimer(g_lib.hwnd, 1); g_quitTimer = 0; }
    if (g_tray.hWnd) { Shell_NotifyIconW(NIM_DELETE, &g_tray); g_tray.hWnd = nullptr; }
    if (g_lib.controller) { SaveBounds(&g_lib); g_lib.controller->put_IsVisible(FALSE); }
    if (g_reader.controller) { SaveBounds(&g_reader); g_reader.controller->put_IsVisible(FALSE); }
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
            new ScriptCompletedHandler([](HRESULT, LPCWSTR) {
                if (--g_pendingFlush <= 0) FinishQuit();
            }));
    }
    if (g_pendingFlush <= 0) FinishQuit();
    else g_quitTimer = SetTimer(g_lib.hwnd, 1, 2500, nullptr);  // a frozen page must not block quit
}

// ---------- window proc ----------
static std::wstring BaseTitle(Kind kind) { return kind == KindLibrary ? L"zotlet" : L"Reader"; }
static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    WindowInfo* w = (WindowInfo*)GetWindowLongPtrW(hwnd, GWLP_USERDATA);
    switch (msg) {
        case WM_SIZE:
            if (w && w->controller) { RECT rc; GetClientRect(hwnd, &rc); w->controller->put_Bounds(rc); }
            return 0;
        case WM_CLOSE:
            // Hiding keeps Word (ZoteroMessageWindow) and WPS (127.0.0.1:23119) citations alive in the background.
            if (!g_terminating) { ShowWindow(hwnd, SW_HIDE); if (w && w->controller) w->controller->put_IsVisible(FALSE); return 0; }
            DestroyWindow(hwnd);
            return 0;
        case WM_TIMER:
            if (wp == 1) { Log(L"quit: flush timed out after 2.5 s"); FinishQuit(); }
            return 0;
        case TRAY_MSG:
            if (lp == WM_LBUTTONUP || lp == WM_LBUTTONDBLCLK) ShowLibrary();
            else if (lp == WM_RBUTTONUP) BuildTrayMenu(hwnd);
            return 0;
        case WM_COMMAND: {
            int id = LOWORD(wp);
            switch (id) {
                case IDM_FILE_LIB: case IDM_TRAY_LIB: ShowLibrary(); return 0;
                case IDM_FILE_READER: case IDM_TRAY_READER: ShowReader(std::wstring()); return 0;
                case IDM_FILE_CLOSE: PostMessageW(hwnd, WM_CLOSE, 0, 0); return 0;
                case IDM_FILE_QUIT: case IDM_TRAY_QUIT: BeginQuit(); return 0;
                case IDM_VIEW_RELOAD: if (w && w->web) w->web->Reload(); return 0;
                case IDM_HELP_ABOUT:
                    ShowLibrary();
                    if (g_lib.web) g_lib.web->ExecuteScript(L"document.getElementById('btn-about')?.click()", nullptr);
                    return 0;
                case IDM_TRAY_FOLDER: ShellExecuteW(nullptr, L"open", (ZotletHome()).c_str(), nullptr, nullptr, SW_SHOWNORMAL); return 0;
                case IDM_TRAY_LOG: ShellExecuteW(nullptr, L"open", (ZotletHome() + L"\\zotlet.log").c_str(), nullptr, nullptr, SW_SHOWNORMAL); return 0;
            }
            if (id == IDM_VIEW_FULL && w) {
                static WINDOWPLACEMENT before[2] = {};
                int slot = w->kind == KindLibrary ? 0 : 1;
                DWORD style = (DWORD)GetWindowLongPtrW(hwnd, GWL_STYLE);
                if (style & WS_OVERLAPPEDWINDOW) {
                    before[slot].length = sizeof(before[slot]); GetWindowPlacement(hwnd, &before[slot]);
                    MONITORINFO mi = { sizeof(mi) }; GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY), &mi);
                    SetWindowLongPtrW(hwnd, GWL_STYLE, style & ~WS_OVERLAPPEDWINDOW);
                    SetWindowPos(hwnd, HWND_TOP, mi.rcMonitor.left, mi.rcMonitor.top, mi.rcMonitor.right - mi.rcMonitor.left, mi.rcMonitor.bottom - mi.rcMonitor.top, SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
                } else {
                    SetWindowLongPtrW(hwnd, GWL_STYLE, style | WS_OVERLAPPEDWINDOW);
                    SetWindowPlacement(hwnd, &before[slot]);
                    SetWindowPos(hwnd, nullptr, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
                }
                return 0;
            }
            return 0;
        }
        case WM_QUERYENDSESSION:
        case WM_ENDSESSION:
            BeginQuit();
            return TRUE;
        case WM_DESTROY:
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
    wc.hIconSm = wc.hIcon;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = (HBRUSH)GetStockObject(BLACK_BRUSH);
    wc.lpszClassName = cls;
    RegisterClassExW(&wc);
    int defW = kind == KindLibrary ? 1120 : 1280, defH = kind == KindLibrary ? 740 : 860;
    HDC dc = GetDC(nullptr);
    int dpi = GetDeviceCaps(dc, LOGPIXELSX); ReleaseDC(nullptr, dc);
    RECT saved = LoadBounds(kind);
    bool have = saved.right > 0;
    int w = have ? saved.right : MulDiv(defW, dpi, 96);
    int h = have ? saved.bottom : MulDiv(defH, dpi, 96);
    int x = have ? saved.left : (GetSystemMetrics(SM_CXSCREEN) - w) / 2;
    int y = have ? saved.top : (GetSystemMetrics(SM_CYSCREEN) - h) / 2;
    RECT work; SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
    if (x + w > work.right) x = work.right - w; if (x < work.left) x = work.left;
    if (y + h > work.bottom) y = work.bottom - h; if (y < work.top) y = work.top;
    WindowInfo* info = kind == KindLibrary ? &g_lib : &g_reader;
    info->kind = kind;
    HWND hwnd = CreateWindowExW(0, cls, BaseTitle(kind).c_str(), WS_OVERLAPPEDWINDOW, x, y, w, h, nullptr, nullptr, hInst, nullptr);
    info->hwnd = hwnd;
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, (LONG_PTR)info);
    // the native menu bar (Ctrl+S / Ctrl+O / Ctrl+F are deliberately absent: the pages handle them)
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
int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE, LPWSTR, int show) {
    InitializeCriticalSection(&g_logLock);
    HANDLE mutex = CreateMutexW(nullptr, TRUE, APP_MUTEX);
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        // a second launch: bring the running shell back instead of a second UI
        HWND lib = FindWindowW(CLASS_LIB, nullptr);
        if (lib) { ShowWindow(lib, SW_SHOW); SetForegroundWindow(lib); }
        return 0;
    }
    Log(L"Zotlet.app shell: starting");
    if (!StartServer()) { StopServer(); return 1; }
    UpdatePortUrl();

    g_lib.hwnd = MakeWindow(KindLibrary);
    g_reader.hwnd = MakeWindow(KindReader);
    BuildAccelerators();
    g_tray.cbSize = sizeof(g_tray);
    g_tray.hWnd = g_lib.hwnd;
    g_tray.uID = 1;
    g_tray.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
    g_tray.uCallbackMessage = TRAY_MSG;
    g_tray.hIcon = LoadIconW(hInst, MAKEINTRESOURCEW(IDI_APPICON));
    lstrcpynW(g_tray.szTip, L"zotlet", 128);
    Shell_NotifyIconW(NIM_ADD, &g_tray);

    // One shared environment (one user data folder) so both windows share the profile and BroadcastChannel works.
    std::wstring data = ExeDir() + L"\\WebView2";
    wchar_t local[MAX_PATH]; DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", local, MAX_PATH);
    if (n > 0 && n < MAX_PATH) { data = std::wstring(local) + L"\\zotlet\\WebView2"; CreateDirectoryW(local, nullptr); CreateDirectoryW(data.c_str(), nullptr); }
    HMODULE loader = LoadLibraryW((ExeDir() + L"\\WebView2Loader.dll").c_str());
    if (!loader) {
        Log(L"webview: WebView2Loader.dll not found next to Zotlet.exe");
        MessageBoxW(nullptr, L"WebView2Loader.dll is missing next to Zotlet.exe. Reinstall zotlet.", L"zotlet", MB_ICONERROR);
        return 1;
    }
    typedef HRESULT (__stdcall *CreateEnvFn)(PCWSTR, PCWSTR, ICoreWebView2EnvironmentOptions*, ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*);
    CreateEnvFn createEnv = (CreateEnvFn)GetProcAddress(loader, "CreateCoreWebView2EnvironmentWithOptions");
    if (!createEnv) {
        MessageBoxW(nullptr, L"WebView2Loader.dll is not a valid WebView2 loader. Reinstall zotlet.", L"zotlet", MB_ICONERROR);
        return 1;
    }
    ShowWindow(g_lib.hwnd, show);
    ShowWindow(g_reader.hwnd, SW_HIDE);
    MSG msg;
    bool envReady = false;
    createEnv(nullptr, data.c_str(), nullptr, new EnvCompletedHandler([&](HRESULT hr, ICoreWebView2Environment* env) {
        if (FAILED(hr) || !env) {
            Log(L"webview: the WebView2 runtime is missing");
            MessageBoxW(nullptr,
                L"zotlet needs the Microsoft Edge WebView2 runtime.\n\nInstall it from:\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703",
                L"zotlet", MB_ICONINFORMATION);
            PostQuitMessage(1);
            return;
        }
        g_env = env; env->AddRef(); envReady = true;
    }));
    // The pump runs until quit; the library webview is created as soon as the environment is ready.
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        if (envReady && !g_lib.controller && g_lib.hwnd) { CreateWebView(&g_lib); envReady = false; }
        if (TranslateAcceleratorW(g_lib.hwnd, g_accel, &msg) || TranslateAcceleratorW(g_reader.hwnd, g_accel, &msg)) continue;
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    StopServer();
    return (int)msg.wParam;
}
