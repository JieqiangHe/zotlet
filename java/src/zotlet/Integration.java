package zotlet;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static zotlet.Json.arr;
import static zotlet.Json.list;
import static zotlet.Json.map;
import static zotlet.Json.obj;

/**
 * Word processor integration (port of src/integration.js): speaks the protocol of Zotero's
 * word-processor plugins, so "Add/Edit Citation", "Add/Edit Bibliography", "Refresh",
 * "Document Preferences" and "Unlink Citations" work against the zotlet library from Microsoft
 * Word (through Zotero's own Word template, see Word.java) and from WPS Office (through zotlet's
 * own add-in, java/wps/), and the documents stay usable with Zotero in Word and in both word
 * processors: the same ADDIN fields, the same ZOTERO_PREF_n document properties.
 *
 * HTTP 23119 — the "HTTP citing protocol" (/connector/document/*): zotlet's WPS add-in drives it
 * (fetch from WPS's local WebView, so the CORS rules allow a local Origin), any other HTTP client
 * gets Zotero's "Http" field type. Word for Mac reaches this port too (/integration/macWordCommand).
 */
public final class Integration {
    public static final int HTTP_PORT = 23119;
    public static final String SCHEMA = "https://github.com/citation-style-language/schema/raw/master/csl-citation.json";
    public static final String COMPAT_VERSION = "6.0.0";
    private static final String DEFAULT_STYLE = "nature";
    private static final SecureRandom RANDOM = new SecureRandom();

    /** What a document session needs from the app. */
    public interface Ctx {
        List<Map<String, Object>> items() throws IOException;
        List<Citations.Style> styles();
        /** The picker; null = cancelled. */
        Map<String, Object> pick(Map<String, Object> spec) throws Exception;
        /** Download a style a document uses; throws if that fails. */
        void installStyle(String uri) throws Exception;
        Citations citations();
    }

    /** A document RPC on the client ("Document.getFields", …). */
    public interface Rpc {
        Object call(String method, List<Object> args) throws Exception;
    }

    static String rid() {
        byte[] b = new byte[6];
        RANDOM.nextBytes(b);
        String s = Base64.getUrlEncoder().withoutPadding().encodeToString(b).replaceAll("[-_]", "");
        if (s.length() > 8) s = s.substring(0, 8);
        while (s.length() < 8) s += "0";
        return s;
    }

    // Stable Zotero-style item URI for a zotlet item id (unchanged from earlier zotlet versions,
    // so citations already in documents keep matching).
    static String zkey(String s) {
        String a = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
        BigInteger h = BigInteger.ZERO, b31 = BigInteger.valueOf(31), b33 = BigInteger.valueOf(33);
        for (int k = 0; k < s.length(); k++) h = h.add(BigInteger.valueOf(s.charAt(k)).multiply(b31.pow(k)));
        StringBuilder out = new StringBuilder();
        for (int k = 0; k < 8; k++) out.append(a.charAt(h.divide(b33.pow(k)).mod(b33).intValue()));
        return out.toString();
    }

    public static String itemURI(Object id) {
        return "http://zotero.org/users/local/zotlet/items/" + zkey(Json.jsString(id));
    }

    // ---------- styles ----------

    /** Map a style URI stored in a document (or a bare id) to an installed style id, else null. */
    public static String resolveStyle(Object value, List<Citations.Style> styles) {
        if (!(value instanceof String) || ((String) value).isEmpty()) return null;
        String uri = ((String) value).replace("&quot;", "\"").replace("&amp;", "&");
        String suffix = uri.substring(uri.lastIndexOf('/') + 1);
        for (Citations.Style s : styles) if (s.id.equals(suffix)) return s.id;
        for (Citations.Style s : styles) if (s.uri.equals(uri)) return s.id;
        return null;
    }

    static String styleURI(String id, List<Citations.Style> styles) {
        for (Citations.Style s : styles) if (s.id.equals(id) && s.uri != null && !s.uri.isEmpty()) return s.uri;
        return "http://www.zotero.org/styles/" + id;
    }

    // ---------- formatting ----------

    static Map<String, Object> parseCode(Object codeValue) {
        String code = Json.jsString(codeValue);
        int a = code.indexOf('{'), b = code.lastIndexOf('}');
        if (a < 0 || b < a) return null;
        try { return map(Json.parse(code.substring(a, b + 1))); } catch (Json.ParseException e) { return null; }
    }

    private static String escAttr(String s) { return s.replace("&", "&amp;").replace("\"", "&quot;"); }

    static String prefXml(String uri, String fieldType, boolean bibliographyStyleSet, String sessionID, String version) {
        return "<data data-version=\"3\" zotero-version=\"" + version + "\"><session id=\"" + sessionID + "\"/><style id=\"" + escAttr(uri)
            + "\" hasBibliography=\"1\" bibliographyStyleHasBeenSet=\"" + (bibliographyStyleSet ? 1 : 0) + "\"/><prefs><pref name=\"fieldType\" value=\""
            + fieldType + "\"/></prefs></data>";
    }

    static Map<String, Object> readData(Object data) {
        if (!(data instanceof String)) return null;
        try {
            Map<String, Object> parsed = map(Json.parse((String) data));
            if (parsed != null && parsed.get("dataVersion") instanceof Number && ((Number) parsed.get("dataVersion")).doubleValue() == 4) return parsed;
        } catch (Json.ParseException e) { /* old format */ }
        return null;
    }

    private static double d(Object v) { return v instanceof Number ? ((Number) v).doubleValue() : Double.NaN; }

    /** Paragraph settings for Document.setBibliographyStyle, in twips (same rules as Zotero). */
    public static List<Object> bibliographyStyle(List<Object> bib) {
        Map<String, Object> meta = map(bib.get(0));
        List<Object> tabs = new ArrayList<>();
        double first = 0, indent = 0;
        if (Json.truthy(meta.get("hangingindent"))) { indent = 720; first = -720; }
        else if (Json.truthy(meta.get("second-field-align"))) {
            double at = 24 + d(meta.get("maxoffset")) * 120;
            first = -at;
            if ("margin".equals(meta.get("second-field-align"))) tabs.add(0L);
            else { indent = at; tabs.add(Json.normalizeNumber(at)); }
        }
        return arr(Json.normalizeNumber(first), Json.normalizeNumber(indent), Json.normalizeNumber(240 * d(meta.get("linespacing"))),
            Json.normalizeNumber(240 * d(meta.get("entryspacing"))), tabs, (long) tabs.size());
    }

    static String bibRtf(List<Object> bib) {
        Map<String, Object> meta = map(bib.get(0));
        double n = Json.truthy(meta.get("second-field-align")) ? Math.max(480, d(meta.get("maxoffset")) * 150) : 720;
        String ns = Json.number(n);
        String indent = Json.truthy(meta.get("hangingindent")) || Json.truthy(meta.get("second-field-align")) ? "\\li" + ns + "\\fi-" + ns + " " : "";
        List<String> entries = new ArrayList<>();
        for (Object e : list(bib.get(1))) entries.add(Json.jsString(e).replaceAll(Text.WS + "+$", ""));
        return "{\\rtf " + indent + String.join("\\par ", entries) + "}";
    }

    static String doiKey(Object doi) {
        return doi instanceof String ? Text.lower(Text.trim((String) doi)).replaceFirst("^https?://(dx\\.)?doi\\.org/", "") : "";
    }

    static List<Object> unique(List<Object> values) {
        Set<Object> out = new LinkedHashSet<>();
        for (Object v : values) if (Json.truthy(v)) out.add(v);
        return new ArrayList<>(out);
    }

    /** Library lookups by zotlet id and by DOI (for citations written by Zotero). */
    static final class Lib {
        List<Map<String, Object>> items;
        Map<String, Map<String, Object>> byId = new HashMap<>(), byDOI = new HashMap<>();
    }

    static Lib libraryIndex(Ctx ctx) throws IOException {
        Lib lib = new Lib();
        lib.items = ctx.items();
        for (Map<String, Object> i : lib.items) lib.byId.put(Json.jsString(i.get("id")), i);
        for (Map<String, Object> i : lib.items) if (!doiKey(i.get("DOI")).isEmpty()) lib.byDOI.put(doiKey(i.get("DOI")), i);
        return lib;
    }

    /**
     * Point a citation item at the zotlet library when possible: by id, else by DOI (a citation
     * inserted by Zotero). Existing URIs are kept first, so Zotero still finds its own items.
     */
    static Map<String, Object> matchCitationItem(Map<String, Object> ci, Lib lib) {
        Map<String, Object> itemData = map(ci.get("itemData"));
        Map<String, Object> found = lib.byId.get(Json.jsString(ci.get("id")));
        if (found == null) found = lib.byDOI.get(doiKey(itemData == null ? null : itemData.get("DOI")));
        if (found != null) {
            ci.put("id", found.get("id"));
            Map<String, Object> data = new LinkedHashMap<>(found);
            data.put("id", found.get("id"));
            ci.put("itemData", data);
            List<Object> uris = new ArrayList<>();
            if (ci.get("uris") instanceof List) uris.addAll(list(ci.get("uris")));
            uris.add(ci.get("uri"));
            uris.add(itemURI(found.get("id")));
            ci.put("uris", unique(uris));
        } else {
            Map<String, Object> data = itemData == null ? new LinkedHashMap<>() : new LinkedHashMap<>(itemData);
            data.put("id", ci.get("id"));
            ci.put("itemData", data);
            if (!(ci.get("uris") instanceof List && !list(ci.get("uris")).isEmpty())) ci.put("uris", unique(arr(ci.get("uri"), itemURI(ci.get("id")))));
        }
        ci.remove("uri");
        return ci;
    }

    /** [formatted in `mode`, plain text], each [{ citationID: text }, bibliography | false]. */
    private static List<List<Object>> render(Ctx ctx, Path file, Map<String, Object> items, List<Map<String, Object>[]> cites, String mode) throws IOException {
        List<Object> citations = new ArrayList<>();
        for (Map<String, Object>[] c : cites) {
            Map<String, Object> j = c[1];
            List<Object> citationItems = new ArrayList<>();
            for (Object o : list(j.get("citationItems"))) {
                Map<String, Object> ci = new LinkedHashMap<>(map(o));
                ci.remove("itemData");
                ci.remove("uris");
                ci.remove("uri");
                ci.put("id", Json.jsString(ci.get("id")));
                citationItems.add(ci);
            }
            citations.add(obj("citationID", j.get("citationID"), "citationItems", citationItems, "properties", obj("noteIndex", c[0].get("noteIndex"))));
        }
        Citations.Collection collection = new Citations.Collection();
        for (Map.Entry<String, Object> e : items.entrySet()) collection.put(e.getKey(), e.getValue());
        return ctx.citations().render(file, collection, citations, mode);
    }

    private static Path styleFile(Ctx ctx, String style) {
        for (Citations.Style s : ctx.styles()) if (s.id.equals(style)) return s.file;
        throw new UserError("Unknown citation style \"" + style + "\"");
    }

    public static String noCitationsMessage() {
        return noCitationsMessage(false);
    }

    /** Notice when Refresh finds no citations; mentions the bibliography if it was cleared. */
    public static String noCitationsMessage(boolean bibliographyCleared) {
        if (bibliographyCleared) {
            return "No citations found in this document. The bibliography has been cleared.\n\n本文没有找到引用，已清空参考文献。";
        }
        return "No citations found in this document.\n\n本文没有找到引用。";
    }

    private static long noteIndex(List<Object> values, int at) {
        Object n = values != null && at < values.size() ? values.get(at) : null;
        return n instanceof Number ? Math.max(0L, ((Number) n).longValue()) : 0L;
    }

    @SuppressWarnings("unchecked")
    public static int refresh(Object doc, String style, Rpc call, Map<String, Object> options, Ctx ctx) throws Exception {
        List<Object> fields = list(call.call("Document.getFields", arr(doc, options.get("fieldType"))));
        List<Object> ids = list(fields.get(0)), codes = list(fields.get(1));
        List<Object> notes = fields.size() > 2 ? list(fields.get(2)) : null;
        List<Map<String, Object>[]> cites = new ArrayList<>();
        List<Object> bibs = new ArrayList<>();
        Set<Object> seen = new HashSet<>();
        for (int k = 0; k < ids.size(); k++) {
            Object id = ids.get(k);
            String code = Json.jsString(k < codes.size() ? codes.get(k) : null);
            if (code.startsWith("ITEM")) {
                Map<String, Object> j = parseCode(code);
                if (j == null || !(j.get("citationItems") instanceof List)) continue;
                if (!Json.truthy(j.get("citationID")) || seen.contains(j.get("citationID"))) j.put("citationID", rid());
                seen.add(j.get("citationID"));
                cites.add(new Map[]{obj("id", id, "noteIndex", noteIndex(notes, k)), j});
            } else if (code.startsWith("BIBL")) bibs.add(id);
        }
        // Zero citations must still update existing bibliography fields (Zotero empties them).
        if (cites.isEmpty()) {
            for (Object id : bibs) call.call("Field.setText", arr(doc, id, "", false));
            if (options != null) options.put("clearedBibliography", !bibs.isEmpty());
            return 0;
        }
        Lib lib = libraryIndex(ctx);
        Map<String, Object> items = new LinkedHashMap<>();
        for (Map<String, Object>[] c : cites) {
            for (Object o : list(c[1].get("citationItems"))) {
                Map<String, Object> ci = map(o);
                // The library copy wins, so edits made in zotlet show up on refresh.
                matchCitationItem(ci, lib);
                items.put(Json.jsString(ci.get("id")), ci.get("itemData"));
            }
        }
        Path file = styleFile(ctx, style);
        String outputFormat = (String) options.get("outputFormat");
        List<List<Object>> rendered = render(ctx, file, items, cites, outputFormat);
        List<Object> formattedOut = rendered.get(0);
        Map<String, Object> formatted = map(formattedOut.get(0));
        Object bibValue = formattedOut.get(1);
        List<Object> bib = bibValue instanceof List ? list(bibValue) : null;
        Map<String, Object> plain = map(rendered.get(1).get(0));
        for (Map<String, Object>[] c : cites) {
            Object id = c[0].get("id");
            Map<String, Object> j = c[1];
            String cid = Json.jsString(j.get("citationID"));
            String r = Json.jsString(formatted.get(cid));
            j.put("properties", obj("formattedCitation", formatted.get(cid), "plainCitation", plain.get(cid), "noteIndex", c[0].get("noteIndex")));
            j.put("schema", SCHEMA);
            String text = "rtf".equals(outputFormat) ? (r.startsWith("{\\rtf") ? r : "{\\rtf " + r + "}") : r;
            call.call("Field.setText", arr(doc, id, text, true));
            call.call("Field.setCode", arr(doc, id, "ITEM CSL_CITATION " + Json.stringify(j)));
        }
        for (Object id : bibs) {
            // Zotero sets the bibliography paragraph style once per document (bibliographyStyleHasBeenSet).
            // A client that asks for it (alwaysSetBibliographyStyle, WPS) gets it on every refresh: the
            // first refresh of a document written in Word may run before the settings could take effect.
            if (bib != null && Json.truthy(options.get("setBibliographyStyle"))
                && (Json.truthy(options.get("alwaysSetBibliographyStyle")) || !Json.truthy(options.get("bibliographyStyleSet")))) {
                List<Object> args = arr(doc);
                args.addAll(bibliographyStyle(bib));
                call.call("Document.setBibliographyStyle", args);
                options.put("bibliographyStyleSet", true);
            }
            String text;
            if (bib == null) text = "";
            else if ("rtf".equals(outputFormat)) text = bibRtf(bib);
            else {
                Map<String, Object> meta = map(bib.get(0));
                StringBuilder b = new StringBuilder(Json.jsString(meta.get("bibstart")));
                for (Object e : list(bib.get(1))) b.append(Json.jsString(e));
                text = b.append(Json.jsString(meta.get("bibend"))).toString();
            }
            call.call("Field.setText", arr(doc, id, text, true));
        }
        return cites.size();
    }

    static final List<String> COMMANDS = Arrays.asList("addEditCitation", "addEditBibliography", "refresh", "setDocPrefs", "removeCodes");

    /** Info text when the word processor asks for a command zotlet does not implement (Add Note, Add Annotation). */
    public static String unsupportedCommandMessage(String cmd) {
        if ("addNote".equals(cmd) || "addAnnotation".equals(cmd)) {
            return "zotlet does not support notes or annotations yet. You can still insert and refresh citations and bibliographies.\n\n"
                + "zotlet 暂不支持插入笔记或批注，但不影响插入和更新引用、参考文献。";
        }
        return "zotlet does not support this command (" + cmd + "). You can still insert and refresh citations and bibliographies.\n\n"
            + "zotlet 暂不支持此操作（" + cmd + "），但不影响插入和更新引用、参考文献。";
    }

    private static final Pattern MUTATING = Pattern.compile("^(Field\\.(setText|setCode|removeCode|delete)|Document\\.(insertField|convert|setBibliographyStyle))$");
    private static final Pattern STYLE_ID_ATTR = Pattern.compile("<style id=\"([^\"]+)\"");
    private static final Pattern FIELD_TYPE_PREF = Pattern.compile("<pref name=\"fieldType\" value=\"([^\"]+)\"");
    private static final Pattern SESSION_ID = Pattern.compile("<session id=\"([^\"]+)\"");
    private static final Pattern PREFS = Pattern.compile("<prefs>([\\s\\S]*?)</prefs>");
    private static final Pattern EXISTING_FIELD_PREF = Pattern.compile("<pref name=\"fieldType\" value=\"[^\"]*\"" + Text.WS + "*/>");

    private static String group(Pattern p, String s) {
        Matcher m = p.matcher(s);
        return m.find() ? m.group(1) : null;
    }

    private static String message(Throwable e) {
        while ((e instanceof ExecutionException || e instanceof java.util.concurrent.CompletionException) && e.getCause() != null) e = e.getCause();
        String m = e.getMessage();
        return m == null ? e.getClass().getSimpleName() : m;
    }

    /** The document-level state of one command. */
    private static final class Session {
        final Map<String, Object> options;
        final Object doc;
        final Ctx ctx;
        Rpc call;
        List<Citations.Style> styles;
        Map<String, Object> data;
        String rawData;
        String style, stored, sessionID;

        Session(Map<String, Object> options, Object doc, Ctx ctx) { this.options = options; this.doc = doc; this.ctx = ctx; }

        String serializeData() {
            String uri = styleURI(style, styles);
            if (sessionID == null || sessionID.isEmpty()) sessionID = rid();
            String storedFieldType = (String) options.get("storedFieldType");
            if (data == null) {
                Object version = options.get("version");
                // GenOffice documents always said "set" (what worked for the user); Word tracks it like Zotero.
                boolean tracked = Json.truthy(options.get("modernData")) || Json.truthy(options.get("trackBibliographyStyle"));
                String xml = prefXml(uri, storedFieldType, tracked ? Json.truthy(options.get("bibliographyStyleSet")) : true,
                    sessionID, Json.truthy(version) ? Json.jsString(version) : "zotlet");
                Matcher prefs = PREFS.matcher(rawData == null ? "" : rawData);
                if (prefs.find()) {
                    String field = "<pref name=\"fieldType\" value=\"" + storedFieldType + "\"/>";
                    String retained = EXISTING_FIELD_PREF.matcher(prefs.group(1)).find()
                        ? EXISTING_FIELD_PREF.matcher(prefs.group(1)).replaceFirst(Matcher.quoteReplacement(field)) : prefs.group(1) + field;
                    xml = xml.replaceFirst("<prefs>[\\s\\S]*?</prefs>", Matcher.quoteReplacement("<prefs>" + retained + "</prefs>"));
                }
                return xml;
            }
            Map<String, Object> styleOut = new LinkedHashMap<>();
            styleOut.put("styleID", uri);
            Map<String, Object> ds = map(data.get("style"));
            if (ds != null && Json.truthy(ds.get("locale"))) styleOut.put("locale", ds.get("locale"));
            styleOut.put("hasBibliography", true);
            styleOut.put("bibliographyStyleHasBeenSet", options.get("bibliographyStyleSet"));
            Map<String, Object> prefs = map(data.get("prefs")) == null ? new LinkedHashMap<>() : new LinkedHashMap<>(map(data.get("prefs")));
            prefs.put("fieldType", storedFieldType);
            prefs.put("noteType", 0L);
            Object version = options.get("version");
            return Json.stringify(obj("style", styleOut, "prefs", prefs, "sessionID", sessionID,
                "zoteroVersion", Json.truthy(version) ? version : "zotlet", "dataVersion", 4L));
        }

        void setStyle(String s) throws Exception {
            if (s.equals(stored) && s.equals(style)) return;
            style = s;
            if (Json.truthy(options.get("setBibliographyStyle"))) options.put("bibliographyStyleSet", false);
            call.call("Document.setDocumentData", arr(doc, serializeData()));
        }

        boolean hasStyle(Object id) {
            for (Citations.Style s : styles) if (s.id.equals(id)) return true;
            return false;
        }
    }

    private static boolean numberIs(Object v, int n) { return v instanceof Number && ((Number) v).doubleValue() == n; }

    /**
     * Run one plugin command against a document. `call` performs a document RPC on the client.
     * Returns a short note for the server log.
     */
    public static String runSession(String cmd, Rpc call0, Map<String, Object> sessionOptions, Ctx ctx) throws Exception {
        List<Citations.Style> styles = ctx.styles();
        List<Object> active = list(call0.call("Application.getActiveDocument", arr(3L)));
        Object doc = active != null && active.size() > 1 ? active.get(1) : null;
        Map<String, Object> options = obj("fieldType", "Field", "outputFormat", "rtf", "supportedNotes", new ArrayList<>());
        options.putAll(sessionOptions);
        if (active != null && active.size() > 2 && map(active.get(2)) != null) options.putAll(map(active.get(2)));
        // The type new fields get when the document stores none, and the fallback in Document Preferences.
        options.put("defaultFieldType", options.get("fieldType"));
        Session s = new Session(options, doc, ctx);
        s.styles = styles;
        boolean[] mutated = {false};
        s.call = Json.truthy(options.get("finalCommit")) ? (method, args) -> {
            Object value = call0.call(method, args);
            if (MUTATING.matcher(method).matches()) mutated[0] = true;
            return value;
        } : call0;
        Rpc call = (method, args) -> s.call.call(method, args);
        Consumer<String> alertQuiet = (msg) -> { try { call.call("Document.displayAlert", arr(doc, msg, 0L, 0L)); } catch (Exception e) { /* ignore */ } };
        String note = "";
        String ret = null;
        boolean serializable = false;
        try {
            // Zotero protocol: displayAlert(doc, text, icon, buttons) with
            // icon 0=STOP, 1=NOTICE, 2=CAUTION; buttons 0=OK, 1=OK_CANCEL.
            if (!COMMANDS.contains(cmd)) {
                try { call.call("Document.displayAlert", arr(doc, unsupportedCommandMessage(cmd), 1L, 0L)); }
                catch (Exception e) { /* ignore */ }
                return "unsupported: " + cmd;
            }
            if (!"rtf".equals(options.get("outputFormat")) && !"html".equals(options.get("outputFormat"))) throw new UserError("Unsupported output format: " + Json.jsString(options.get("outputFormat")));
            Object rawData = call.call("Document.getDocumentData", arr(doc));
            if (Json.truthy(options.get("modernData")) && !(rawData instanceof String)) throw new UserError("Invalid document data: expected a string");
            s.rawData = rawData instanceof String ? (String) rawData : null;
            String raw = s.rawData == null ? "" : s.rawData;
            s.data = Json.truthy(options.get("modernData")) ? readData(rawData) : null;
            Object storedURI = s.data != null ? (map(s.data.get("style")) == null ? null : map(s.data.get("style")).get("styleID")) : group(STYLE_ID_ATTR, raw);
            s.stored = resolveStyle(storedURI, styles);
            if (Json.truthy(storedURI) && s.stored == null) {
                // The document uses a style zotlet does not have (e.g. one that is no longer built in):
                // download it instead of silently switching the document to another style.
                Throwable reason = null;
                try { ctx.installStyle(Json.jsString(storedURI)); } catch (Throwable e) { reason = e; }
                styles = ctx.styles();
                s.styles = styles;
                s.stored = resolveStyle(storedURI, styles);
                if (s.stored == null && !cmd.equals("setDocPrefs")) {
                    String name = Json.jsString(storedURI);
                    name = name.substring(name.lastIndexOf('/') + 1);
                    throw new UserError("This document uses the citation style \"" + name + "\", which is not installed"
                        + (reason != null ? " and could not be downloaded (" + message(reason) + ")" : "")
                        + ". Install it under Styles in zotlet, or choose another style in Document Preferences.");
                }
            }
            // The field type stored in the document must survive: Zotero refuses a document whose type
            // does not match the word processor (Word and WPS: Field/Bookmark). A document written with
            // bookmarks keeps them (nativeFieldTypes); new documents get the session's main type (Field).
            Map<String, Object> prefsData = s.data == null ? null : map(s.data.get("prefs"));
            Object docFieldType = prefsData != null && Json.truthy(prefsData.get("fieldType")) ? prefsData.get("fieldType") : group(FIELD_TYPE_PREF, raw);
            options.put("storedFieldType", Json.truthy(docFieldType) ? docFieldType : options.get("fieldType"));
            List<Object> nativeTypes = list(options.get("nativeFieldTypes"));
            if (Json.truthy(docFieldType) && nativeTypes != null && nativeTypes.contains(docFieldType)) options.put("fieldType", docFieldType);
            else if ("Bookmark".equals(docFieldType) && Json.truthy(options.get("bookmarks"))) options.put("fieldType", "Bookmark");
            Map<String, Object> dataStyle = s.data == null ? null : map(s.data.get("style"));
            options.put("bibliographyStyleSet", s.data != null ? dataStyle != null && Json.truthy(dataStyle.get("bibliographyStyleHasBeenSet")) : raw.contains("bibliographyStyleHasBeenSet=\"1\""));
            s.style = s.stored != null ? s.stored : s.hasStyle(DEFAULT_STYLE) ? DEFAULT_STYLE : styles.isEmpty() ? null : styles.get(0).id;
            if (s.style == null) throw new UserError("No citation styles are installed");
            Object sid = s.data != null && Json.truthy(s.data.get("sessionID")) ? s.data.get("sessionID") : group(SESSION_ID, raw);
            s.sessionID = sid == null ? null : Json.jsString(sid);
            serializable = true;

            if (cmd.equals("setDocPrefs")) {
                // Zotero's "store citations as bookmarks" option (off by default: Word and WPS both use
                // fields). Existing citations cannot be converted, so it is only offered while the
                // document has none.
                List<Object> fieldIds = list(list(call.call("Document.getFields", arr(doc, options.get("fieldType")))).get(0));
                Map<String, Object> spec = obj("mode", "style", "style", s.style);
                if (Json.truthy(options.get("bookmarks"))) spec.put("bookmarks", "Bookmark".equals(options.get("storedFieldType")));
                spec.put("bookmarksLocked", !fieldIds.isEmpty());
                Map<String, Object> r = ctx.pick(spec);
                if (r == null || !Json.truthy(r.get("style")) || !s.hasStyle(r.get("style"))) { note = "cancelled"; ret = note; }
                else {
                    // Unchecking bookmarks goes back to the session's main field type (Field in Word and
                    // WPS), never to a type this word processor does not have.
                    Object wanted = Json.truthy(options.get("bookmarks")) && fieldIds.isEmpty() && r.get("bookmarks") instanceof Boolean
                        ? ((Boolean) r.get("bookmarks") ? "Bookmark" : options.get("defaultFieldType")) : options.get("storedFieldType");
                    if (!wanted.equals(options.get("storedFieldType"))) {
                        options.put("storedFieldType", wanted);
                        options.put("fieldType", wanted);
                        call.call("Document.setDocumentData", arr(doc, s.serializeData()));
                    }
                    s.setStyle((String) r.get("style"));
                }
            } else if (cmd.equals("addEditCitation")) {
                List<Object> cur = list(call.call("Document.cursorInField", arr(doc, options.get("fieldType"))));
                Map<String, Object> old = cur != null && cur.size() > 1 && Json.jsString(cur.get(1)).startsWith("ITEM") ? parseCode(cur.get(1)) : null;
                List<Object> oldItems = old != null && old.get("citationItems") instanceof List ? list(old.get("citationItems")) : new ArrayList<>();
                Lib lib = libraryIndex(ctx);
                List<Map<String, Object>> pool = new ArrayList<>(lib.items);
                for (Object o : oldItems) {
                    Map<String, Object> ci = map(o);
                    matchCitationItem(ci, lib);
                    boolean present = false;
                    for (Map<String, Object> it : pool) present |= Json.jsString(it.get("id")).equals(Json.jsString(ci.get("id")));
                    if (!present) {
                        Map<String, Object> extra = new LinkedHashMap<>(map(ci.get("itemData")));
                        extra.put("id", Json.jsString(ci.get("id")));
                        pool.add(extra);
                    }
                }
                if (pool.isEmpty()) throw new UserError("Your zotlet library is empty. Add references in zotlet first.");
                // The style menu is only offered for the first citation of a new document;
                // later changes go through Document Preferences, like Zotero.
                List<Object> selected = new ArrayList<>();
                List<Object> selectedItems = new ArrayList<>();
                for (Object o : oldItems) {
                    Map<String, Object> prev = map(o);
                    String id = Json.jsString(prev.get("id"));
                    selected.add(id);
                    Map<String, Object> item = obj("id", id);
                    for (String k : Picker.CITATION_FIELDS) {
                        if (prev.get(k) instanceof String && !Text.trim((String) prev.get(k)).isEmpty()) item.put(k, prev.get(k));
                    }
                    selectedItems.add(item);
                }
                Map<String, Object> r = ctx.pick(obj("mode", "cite", "style", s.style, "askStyle", s.stored == null, "items", new ArrayList<Object>(pool), "selected", selected, "selectedItems", selectedItems));
                Map<String, Map<String, Object>> byId = new HashMap<>();
                for (Map<String, Object> it : pool) byId.put(Json.jsString(it.get("id")), it);
                List<Map<String, Object>> chosen = new ArrayList<>();
                if (r != null && r.get("ids") instanceof List) for (Object id : list(r.get("ids"))) { Map<String, Object> it = byId.get(Json.jsString(id)); if (it != null) chosen.add(it); }
                if (chosen.isEmpty()) { note = "cancelled"; ret = note; }
                else {
                    if (Json.truthy(r.get("style")) && s.hasStyle(r.get("style"))) s.setStyle((String) r.get("style"));
                    List<Object> field = old != null ? cur : list(call.call("Document.insertField", arr(doc, options.get("fieldType"), 0L)));
                    Object fieldId = field.get(0);
                    List<Object> citationItems = new ArrayList<>();
                    Set<String> chosenIds = new HashSet<>();
                    for (Map<String, Object> it : chosen) chosenIds.add(Json.jsString(it.get("id")));
                    Map<String, Map<String, Object>> picked = new HashMap<>();
                    for (Object o : Picker.citationItemsFrom(r.get("citationItems"), chosenIds)) {
                        Map<String, Object> item = map(o);
                        picked.put(Json.jsString(item.get("id")), item);
                    }
                    boolean fromPicker = r.get("citationItems") instanceof List;
                    for (Map<String, Object> it : chosen) {
                        // Keep locator/prefix/suffix of items that were already in this citation,
                        // unless the picker sent new values (including a cleared field).
                        Map<String, Object> prev = null;
                        for (Object o : oldItems) if (Json.jsString(map(o).get("id")).equals(Json.jsString(it.get("id")))) { prev = map(o); break; }
                        Map<String, Object> ci = prev == null ? new LinkedHashMap<>() : new LinkedHashMap<>(prev);
                        Object prevUris = ci.remove("uris");
                        ci.remove("itemData");
                        ci.remove("uri");
                        ci.put("id", it.get("id"));
                        if (fromPicker) {
                            for (String k : Picker.CITATION_FIELDS) ci.remove(k);
                            Map<String, Object> extra = picked.get(Json.jsString(it.get("id")));
                            if (extra != null) for (String k : Picker.CITATION_FIELDS) if (extra.get(k) != null) ci.put(k, extra.get(k));
                        }
                        List<Object> uris = new ArrayList<>();
                        if (prevUris instanceof List) uris.addAll(list(prevUris));
                        uris.add(itemURI(it.get("id")));
                        ci.put("uris", unique(uris));
                        ci.put("itemData", it);
                        citationItems.add(ci);
                    }
                    Map<String, Object> j = obj("citationID", old != null && Json.truthy(old.get("citationID")) ? old.get("citationID") : rid(),
                        "properties", obj("noteIndex", noteIndex(field, 2)), "citationItems", citationItems, "schema", SCHEMA);
                    call.call("Field.setCode", arr(doc, fieldId, "ITEM CSL_CITATION " + Json.stringify(j)));
                    List<String> names = new ArrayList<>();
                    for (Map<String, Object> it : chosen) names.add(Json.jsString(it.get("id")));
                    note = String.join(", ", names);
                }
            } else if (cmd.equals("addEditBibliography")) {
                List<Object> codes = list(list(call.call("Document.getFields", arr(doc, options.get("fieldType")))).get(1));
                boolean has = false;
                for (Object c : codes) has |= Json.jsString(c).startsWith("BIBL");
                if (!has) {
                    Object id = list(call.call("Document.insertField", arr(doc, options.get("fieldType"), 0L))).get(0);
                    call.call("Field.setCode", arr(doc, id, "BIBL {\"uncited\":[],\"omitted\":[],\"custom\":[]} CSL_BIBLIOGRAPHY"));
                }
            } else if (cmd.equals("removeCodes")) {
                Object answer = call.call("Document.displayAlert", arr(doc, "Convert all citations to plain text? They can no longer be refreshed or edited.", 0L, 1L));
                if (!numberIs(answer, 1)) { note = "cancelled"; ret = note; }
                else {
                    List<Object> ids = list(list(call.call("Document.getFields", arr(doc, options.get("fieldType")))).get(0));
                    for (Object id : ids) call.call("Field.removeCode", arr(doc, id));
                    note = ids.size() + " fields unlinked";
                    ret = note;
                }
            }
            if (ret == null) {
                if (s.stored == null) s.setStyle(s.style);
                int n = refresh(doc, s.style, call, options, ctx);
                if (cmd.equals("refresh") && n == 0) {
                    try { call.call("Document.displayAlert", arr(doc, noCitationsMessage(Json.truthy(options.get("clearedBibliography"))), 1L, 0L)); }
                    catch (Exception e) { /* ignore */ }
                }
                String summary = n + " citation" + (n == 1 ? "" : "s") + " · " + s.style;
                note = note.isEmpty() ? summary : note + "  " + summary;
            }
        } catch (Throwable e) {
            note = "error: " + message(e);
            ret = null;
            alertQuiet.accept("zotlet: " + message(e));
        } finally {
            if (Json.truthy(options.get("finalCommit")) && mutated[0] && serializable) {
                try { call.call("Document.setDocumentData", arr(doc, s.serializeData())); }
                catch (Throwable error) { note = "error: " + message(error); alertQuiet.accept("zotlet: " + message(error)); }
            }
            try { call.call("Document.complete", arr(doc)); } catch (Throwable e) { /* ignore */ }
        }
        return ret != null ? ret : note;
    }

    // ---------- HTTP citing protocol ----------

    private static final String BOOKMARKLET_ORIGIN = "https://www.zotero.org";
    private static final Pattern LOCAL_HOST = Pattern.compile("^(?:127\\.0\\.0\\.1|\\[::1\\]|localhost)(?::[0-9]+)?$", Pattern.CASE_INSENSITIVE);
    private static final Map<String, String[][]> PATHS = new HashMap<>();
    static {
        PATHS.put("/connector/ping", new String[][]{{"GET", "POST"}, {"application/json", "text/plain"}});
        PATHS.put("/connector/document/execCommand", new String[][]{{"POST"}, {"application/json"}});
        PATHS.put("/connector/document/respond", new String[][]{{"POST"}, {"application/json"}});
        PATHS.put("/connector/sendToBack", new String[][]{{"GET", "POST"}, {"application/json"}});
    }

    // ---------- CORS for zotlet's WPS add-in ----------

    // WPS loads the add-in (java/wps/) in a local WebView whose Origin is "null", a file:// URL or
    // http://127.0.0.1:<port>; the add-in talks to this port directly with fetch, so its preflight and
    // its answers carry these headers. Only a local Origin is allowed: a page from another site would
    // have to send one of the headers below (which it can), but its Origin is then not echoed.
    static final List<String> WPS_MARKERS = Arrays.asList("x-zotlet-wps", "x-zotero-connector-api-version", "zotero-allowed-request");
    private static final String WPS_ALLOW_HEADERS = "Content-Type, X-Zotero-Connector-API-Version, X-Zotero-Version, Zotero-Allowed-Request, X-Zotlet-WPS";
    private static final Pattern LOCAL_ORIGIN = Pattern.compile("^(?:null|file://.*|https?://(?:127\\.0\\.0\\.1|\\[::1\\]|localhost)(?::[0-9]+)?)$", Pattern.CASE_INSENSITIVE);

    /** True when `name` is one of the headers that mark a request as coming from the WPS add-in. */
    private static boolean wpsMarker(String name) { return name != null && WPS_MARKERS.contains(Text.lower(Text.trim(name))); }

    /**
     * The Access-Control-* headers for a request of the WPS add-in (identified by one of its headers, or
     * by the headers its preflight asks for), else null. Any local Origin is echoed; "null" gets `*`.
     */
    static String wpsCors(HttpLite.Request request) {
        String host = request.header("host");
        if (host == null || !LOCAL_HOST.matcher(host).matches()) return null;
        boolean wps = false;
        for (String name : request.headers.keySet()) if (wpsMarker(name)) wps = true;
        String asked = request.header("access-control-request-headers");
        if (!wps && asked != null) for (String token : asked.split(",")) if (wpsMarker(token)) wps = true;
        if (!wps) return null;
        String origin = request.header("origin");
        boolean local = origin == null || LOCAL_ORIGIN.matcher(Text.trim(origin)).matches();
        if (!local) return null;
        return "Access-Control-Allow-Origin: " + (origin == null || Text.trim(origin).isEmpty() || "null".equalsIgnoreCase(Text.trim(origin)) ? "*" : Text.trim(origin))
            + "\r\nAccess-Control-Allow-Methods: POST, GET, OPTIONS\r\nAccess-Control-Allow-Headers: " + WPS_ALLOW_HEADERS
            + "\r\nAccess-Control-Allow-Private-Network: true\r\n";
    }

    /** Is this the processorName of zotlet's WPS add-in? */
    static boolean isWps(Object processorName) {
        return processorName instanceof String && "wps".equals(Text.lower(Text.trim((String) processorName)));
    }

    /**
     * The session options for WPS Office: Word fields (ADDIN), Word's document data (XML, data-version 3,
     * ZOTERO_PREF_n), the bibliography paragraph style on every refresh. A .docx written by zotlet in WPS
     * is therefore the same as one written in Word, and Zotero opens both. Text is HTML (the add-in
     * applies italic, bold, super/subscript itself).
     */
    static Map<String, Object> wpsSessionOptions() {
        return obj("fieldType", "Field", "nativeFieldTypes", arr("Field", "Bookmark"), "outputFormat", "html",
            "modernData", false, "setBibliographyStyle", true, "trackBibliographyStyle", true, "alwaysSetBibliographyStyle", true,
            "finalCommit", true, "supportedNotes", arr("footnotes"), "version", COMPAT_VERSION);
    }

    /** Sends one close-delimited HTTP/1.0 response on a connection (the upstream protocol's style). */
    interface Sender { void send(int status, String type, String body); }

    private static Sender sender(Socket socket, HttpLite.Request request) {
        boolean[] done = {false};
        return (status, type, body) -> {
            synchronized (done) {
                if (done[0] || socket.isClosed()) return;
                done[0] = true;
            }
            StringBuilder header = new StringBuilder("HTTP/1.0 " + status + " " + HttpLite.reason(status) + "\r\nX-Zotero-Version: " + COMPAT_VERSION + "\r\nX-Zotero-Connector-API-Version: 3\r\n");
            String wps = wpsCors(request);
            if (wps != null) header.append(wps);
            else if (BOOKMARKLET_ORIGIN.equals(request.header("origin")) && LOCAL_HOST.matcher(request.header("host") == null ? "" : request.header("host")).matches()) {
                header.append("Access-Control-Allow-Origin: ").append(BOOKMARKLET_ORIGIN).append("\r\nAccess-Control-Allow-Methods: POST, GET, OPTIONS\r\n")
                    .append("Access-Control-Allow-Headers: Content-Type,X-Zotero-Connector-API-Version,X-Zotero-Version\r\n");
            }
            if (type != null) header.append("Content-Type: ").append(type).append("\r\n");
            if (body == null || body.isEmpty()) header.append("Content-Length: 0\r\n");
            header.append("\r\n");
            if (body != null) header.append(body);
            try {
                OutputStream o = socket.getOutputStream();
                o.write(header.toString().getBytes(StandardCharsets.UTF_8));
                o.flush();
            } catch (IOException e) { /* client gone */ }
            closeGently(socket);
        };
    }

    /**
     * Close after a response without a TCP reset: a plain close() with unread request bytes sends RST, which can
     * discard the response before the client has read it (seen as "fetch failed" on a slow machine).
     */
    static void closeGently(Socket socket) {
        try {
            socket.shutdownOutput();
            socket.setSoTimeout(200);
            InputStream in = socket.getInputStream();
            byte[] buf = new byte[4096];
            long until = System.currentTimeMillis() + 500;
            while (System.currentTimeMillis() < until && in.read(buf) >= 0) { /* drain until the client closes */ }
        } catch (IOException e) { /* gone or timed out */ }
        try { socket.close(); } catch (IOException e) { /* ignore */ }
    }

    private static List<Object> fieldTuple(Object field) {
        Map<String, Object> f = map(field);
        return f == null ? null : arr(f.get("id"), f.get("code"), f.get("noteIndex"));
    }

    private static List<Object> fieldsTuple(Object fields) {
        List<Object> ids = new ArrayList<>(), codes = new ArrayList<>(), notes = new ArrayList<>(), adjacent = new ArrayList<>();
        List<Object> all = list(fields) == null ? new ArrayList<>() : list(fields);
        for (Object o : all) {
            Map<String, Object> f = map(o) == null ? new HashMap<>() : map(o);
            ids.add(f.get("id")); codes.add(f.get("code")); notes.add(f.get("noteIndex")); adjacent.add(f.get("adjacent"));
        }
        return arr(ids, codes, notes, adjacent);
    }

    /** The command in progress over HTTP: each response carries the next RPC. */
    private static final class Transaction {
        volatile Sender send;
        volatile CompletableFuture<Object> waiting;
        volatile String processorName;
    }

    private static final class HttpIntegration {
        final Ctx ctx;
        final Consumer<String> log;
        volatile Transaction transaction;

        Path wordDir, dataDir;

        HttpIntegration(Ctx ctx, Consumer<String> log) { this.ctx = ctx; this.log = log; }

        void handle(Socket socket) {
            HttpLite.Request request;
            try {
                socket.setSoTimeout(60000);
                request = HttpLite.readHead(socket.getInputStream());
            } catch (IOException e) {
                try { socket.close(); } catch (IOException x) { /* ignore */ }
                return;
            }
            if (request == null) { try { socket.close(); } catch (IOException x) { /* ignore */ } return; }
            Sender send = sender(socket, request);
            try {
                String host = request.header("host");
                if (host == null || !LOCAL_HOST.matcher(host).matches()) { send.send(400, "text/plain", "Invalid Host header\n"); return; }
                String pathname = request.path.split("\\?", 2)[0];
                if (pathname.equals("/integration/macWordCommand") && wordDir != null) {
                    // Word for Mac (Zotero's template): answer at once, then work on the document.
                    Map<String, String> query = query(request.path);
                    send.send(200, "text/plain", "");
                    Word.runMac(query.getOrDefault("command", ""), query.get("document"), wordDir, dataDir, ctx, log);
                    return;
                }
                String[][] endpoint = PATHS.get(pathname);
                if (endpoint == null) { send.send(404, "text/plain", "No endpoint found\n"); return; }
                String method = request.method;
                if (method.equals("HEAD") || method.equals("OPTIONS")) { send.send(200, null, null); return; }
                if (!Arrays.asList("GET", "POST", "PUT", "PATCH", "DELETE").contains(method)) { send.send(501, "text/plain", "Method not implemented\n"); return; }
                String body = "";
                if (!method.equals("GET")) {
                    String length = request.header("content-length");
                    if ((length == null || !length.matches("^[0-9]+$")) && !method.equals("DELETE")) { send.send(400, "text/plain", "Content-length not provided\n"); return; }
                    long n = length == null ? 0 : Long.parseLong(length);
                    if (n > 20_000_000) { send.send(413, "text/plain", "Request is too large\n"); return; }
                    body = new String(HttpLite.readBody(request, (int) n), StandardCharsets.UTF_8);
                }
                socket.setSoTimeout(0); // a document command waits for the user in the picker; never time it out
                if (!Arrays.asList(endpoint[0]).contains(method)) { send.send(400, "text/plain", "Endpoint does not support method\n"); return; }
                // Same rule as Zotero: browsers must send a connector header (blocks cross-site form posts).
                String ua = request.header("user-agent");
                boolean browser = (ua != null && ua.startsWith("Mozilla/")) || request.headers.containsKey("origin");
                if (browser && request.header("x-zotero-connector-api-version") == null && request.header("zotero-allowed-request") == null
                    && !(pathname.equals("/connector/ping") && "navigate".equals(request.header("sec-fetch-mode")))) {
                    closeGently(socket);
                    return;
                }
                Object data = null;
                String ct = request.header("content-type");
                String type = ct == null ? null : ct.split(Text.WS + "*;")[0];
                if (!method.equals("GET") && type != null) {
                    if (!Arrays.asList(endpoint[1]).contains(type)) { send.send(400, "text/plain", "Endpoint does not support content-type\n"); return; }
                    if (type.equals("application/json")) {
                        try { data = Json.parse(body.isEmpty() ? "null" : body); } catch (Json.ParseException e) { send.send(400, "text/plain", "Invalid JSON provided\n"); return; }
                    } else data = body.isEmpty() ? null : body;
                }
                if (pathname.equals("/connector/ping")) {
                    if (method.equals("GET")) send.send(200, "text/html", "<!DOCTYPE html><html><body>Zotero is running</body></html>");
                    else {
                        String emptyHash = md5("");
                        send.send(200, "application/json", Json.stringify(obj("prefs", obj(
                            "automaticSnapshots", false, "downloadAssociatedFiles", false,
                            "supportsAttachmentUpload", false, "supportsTagsAutocomplete", false, "googleDocsAddNoteEnabled", false,
                            "googleDocsAddAnnotationEnabled", false, "canUserAddNote", false, "googleDocsCitationExplorerEnabled", false,
                            "translatorsHash", emptyHash, "sortedTranslatorHash", emptyHash))));
                    }
                    return;
                }
                if (pathname.equals("/connector/sendToBack")) { send.send(200, null, null); return; }
                if (pathname.equals("/connector/document/respond")) {
                    if (data instanceof String) { try { data = Json.parse((String) data); } catch (Json.ParseException e) { /* keep text */ } }
                    Transaction t = transaction;
                    if (t == null || t.waiting == null) { send.send(500, null, null); return; }
                    CompletableFuture<Object> waiting = t.waiting;
                    t.waiting = null;
                    t.send = send;
                    Map<String, Object> d = map(data);
                    if (d != null && Json.truthy(d.get("error"))) {
                        String message = "Alert".equals(d.get("error")) ? Json.jsString(d.get("message")) : "Tab Not Available Error".equals(d.get("error"))
                            ? "The " + (t.processorName != null ? t.processorName : "document") + " tab is no longer available." : "HTTP integration error";
                        waiting.completeExceptionally(new IOException(message));
                    } else waiting.complete(data);
                    return;
                }
                // execCommand
                Map<String, Object> d = map(data);
                if (d == null || !(d.get("command") instanceof String)) { send.send(400, "text/plain", "Missing command\n"); return; }
                String command = (String) d.get("command");
                boolean[] wps = {isWps(d == null ? null : d.get("processorName"))};
                Transaction current;
                synchronized (this) {
                    if (transaction != null) { send.send(503, "text/plain", "Integration transaction is already in progress"); return; }
                    current = new Transaction();
                    current.send = send;
                    transaction = current;
                }
                Rpc call = (rpc, args) -> {
                    List<Object> rpcArgs = rpc.equals("Application.getActiveDocument") ? new ArrayList<>() : args;
                    String payload = Json.stringify(obj("command", rpc, "arguments", rpcArgs));
                    if (rpc.equals("Document.complete")) {
                        current.send.send(200, "application/json", payload);
                        synchronized (this) { if (transaction == current) transaction = null; }
                        return null;
                    }
                    CompletableFuture<Object> f = new CompletableFuture<>();
                    current.waiting = f;
                    current.send.send(200, "application/json", payload);
                    Object value;
                    try { value = f.get(); }
                    catch (ExecutionException e) { throw e.getCause() instanceof Exception ? (Exception) e.getCause() : e; }
                    if (rpc.equals("Application.getActiveDocument")) {
                        Map<String, Object> v = map(value);
                        if (isWps(v == null ? null : v.get("processorName"))) wps[0] = true;
                        current.processorName = wps[0] ? "WPS" : v != null && Json.truthy(v.get("processorName")) ? Json.jsString(v.get("processorName")) : "HTTP integration";
                        return arr(3L, v == null ? null : v.get("documentID"), wps[0] ? wpsSessionOptions() : obj(
                            "outputFormat", v != null && Json.truthy(v.get("outputFormat")) ? v.get("outputFormat") : "html",
                            "supportedNotes", v != null && Json.truthy(v.get("supportedNotes")) ? v.get("supportedNotes") : arr("footnotes")));
                    }
                    if (rpc.equals("Document.cursorInField") || rpc.equals("Document.insertField")) return fieldTuple(value);
                    if (rpc.equals("Document.getFields")) return fieldsTuple(value == null ? new ArrayList<>() : value);
                    return value;
                };
                Thread t = new Thread(() -> {
                    try {
                        String note = runSession(command, call, obj("fieldType", "Http", "outputFormat", "html", "supportedNotes", arr("footnotes"),
                            "modernData", true, "setBibliographyStyle", true, "finalCommit", true, "version", COMPAT_VERSION), ctx);
                        log.accept(Text.padEnd(command, 20) + " " + note);
                    } catch (Throwable e) {
                        log.accept("error: " + message(e));
                        current.send.send(500, null, null);
                    } finally {
                        synchronized (this) { if (transaction == current) transaction = null; }
                    }
                }, "zotlet-http-command");
                t.setDaemon(true);
                t.start();
            } catch (Throwable e) {
                log.accept("HTTP error: " + message(e));
                send.send(500, null, null);
            }
        }
    }

    /** The query of a request path, decoded. */
    static Map<String, String> query(String path) {
        Map<String, String> out = new LinkedHashMap<>();
        int q = path.indexOf('?');
        if (q < 0) return out;
        for (String part : path.substring(q + 1).split("&")) {
            if (part.isEmpty()) continue;
            int eq = part.indexOf('=');
            String k = eq < 0 ? part : part.substring(0, eq), v = eq < 0 ? "" : part.substring(eq + 1);
            try { out.putIfAbsent(Text.decodeURIComponent(k.replace('+', ' ')), Text.decodeURIComponent(v.replace('+', ' '))); }
            catch (IllegalArgumentException e) { /* skip */ }
        }
        return out;
    }

    private static String md5(String s) {
        try {
            byte[] h = MessageDigest.getInstance("MD5").digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder b = new StringBuilder();
            for (byte x : h) b.append(String.format("%02x", x & 0xff));
            return b.toString();
        } catch (Exception e) { return ""; }
    }

    // ---------- listeners ----------

    public final ServerSocket http;
    private final ExecutorService pool = Executors.newCachedThreadPool(r -> { Thread t = new Thread(r, "zotlet-integration"); t.setDaemon(true); return t; });

    private Integration(ServerSocket http) { this.http = http; }

    private static ServerSocket listen(String host, int port, Consumer<String> warn) {
        try {
            ServerSocket s = new ServerSocket();
            s.setReuseAddress(!Picker.WINDOWS);
            s.bind(new java.net.InetSocketAddress(InetAddress.getByName(host), port));
            return s;
        } catch (java.net.BindException e) {
            warn.accept("Port " + port + " is in use (is Zotero running?). Quit it to cite from Word or WPS with zotlet.");
        } catch (IOException e) {
            warn.accept("Cannot listen on port " + port + ": " + e.getMessage());
        }
        return null;
    }

    /**
     * Start the listener. A port that is taken (usually by Zotero itself) is skipped with a
     * message instead of failing the whole app.
     */
    public static Integration start(Ctx ctx, String host, int httpPort, Consumer<String> log, Consumer<String> warn) {
        return start(ctx, host, httpPort, log, warn, null, null);
    }

    /** As above; with `wordDir` (zotlet's word/ folder) Microsoft Word can cite too (see Word.java). */
    public static Integration start(Ctx ctx, String host, int httpPort, Consumer<String> log, Consumer<String> warn, Path wordDir, Path dataDir) {
        Integration in = new Integration(listen(host, httpPort, warn));
        HttpIntegration web = new HttpIntegration(ctx, log);
        if (wordDir != null && Word.mode().equals("mac")) { web.wordDir = wordDir; web.dataDir = dataDir; }
        if (in.http != null) in.accept(in.http, web::handle);
        if (wordDir != null && Word.mode().equals("windows")) in.wordHelper = Word.startWindows(wordDir, dataDir, ctx, log, warn);
        return in;
    }

    private void accept(ServerSocket server, Consumer<Socket> handler) {
        Thread t = new Thread(() -> {
            while (!server.isClosed()) {
                try {
                    Socket s = server.accept();
                    pool.submit(() -> handler.accept(s));
                } catch (IOException e) {
                    if (server.isClosed()) break;
                }
            }
        }, "zotlet-accept-" + server.getLocalPort());
        t.setDaemon(true);
        t.start();
    }

    private Word.Windows wordHelper;

    /** Is Word's Windows helper running (with its ZoteroMessageWindow)? */
    public boolean wordListening() { return wordHelper != null && wordHelper.alive(); }

    public void close() {
        if (wordHelper != null) wordHelper.close();
        if (http != null) try { http.close(); } catch (IOException e) { /* ignore */ }
        pool.shutdownNow();
        try { pool.awaitTermination(1, TimeUnit.SECONDS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }
}
