package zotlet;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.StandardCopyOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;

import static zotlet.Json.list;
import static zotlet.Json.map;

/**
 * PDFs attached to library items. Metadata lives in attachments.json (never in library.json, so
 * CSL stays CSL). A copy is a file under files/&lt;item-id&gt;/; a link is only the original path.
 * Linked files are never copied or deleted.
 */
public final class Attachments {
    public static final long MAX_PDF_BYTES = 300L * 1024 * 1024;

    public final Path dir, file, filesDir;
    private final Supplier<Instant> now;
    private final Object lock = new Object();

    public Attachments(Path dir) { this(dir, Instant::now); }

    public Attachments(Path dir, Supplier<Instant> now) {
        this.dir = dir;
        this.file = dir.resolve("attachments.json");
        this.filesDir = dir.resolve("files");
        this.now = now;
    }

    /** Opens the primary PDF. The opener runs outside the lock (the viewer must not block writes). */
    public interface Opener { void open(Path path) throws Exception; }

    private static final class Data {
        Map<String, Object> root;
        List<Object> files;
    }

    private Data load() throws IOException {
        Object raw;
        try {
            String text = new String(Files.readAllBytes(file), StandardCharsets.UTF_8);
            if (text.startsWith("\uFEFF")) text = text.substring(1);
            raw = Text.trim(text).isEmpty() ? new LinkedHashMap<>() : Json.parse(text);
        } catch (NoSuchFileException e) {
            raw = new LinkedHashMap<>();
        } catch (Json.ParseException e) {
            throw new IOException(file + " is not valid JSON. Fix or move it, then reload.");
        }
        if (!(raw instanceof Map)) throw new IOException(file + " must contain a JSON object");
        Map<String, Object> root = map(raw);
        if (!root.containsKey("version")) root.put("version", 1L);
        if (root.get("files") == null) root.put("files", new ArrayList<>());
        if (!(root.get("files") instanceof List)) throw new IOException(file + " must contain a files array");
        Data d = new Data();
        d.root = root;
        d.files = list(root.get("files"));
        return d;
    }

    private void save(Data d) throws IOException {
        Store.writeAtomic(file, (Json.pretty(d.root) + "\n").getBytes(StandardCharsets.UTF_8), true);
    }

    private static List<Map<String, Object>> maps(List<Object> files) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object o : files) if (map(o) != null) out.add(map(o));
        return out;
    }

    private static boolean flag(Object v) { return Boolean.TRUE.equals(v); }

    /** One primary per item: the first file that says so, otherwise the earliest. */
    private static void ensurePrimary(List<Object> files) {
        Map<String, Map<String, Object>> first = new LinkedHashMap<>();
        Map<String, Map<String, Object>> primary = new LinkedHashMap<>();
        for (Map<String, Object> f : maps(files)) {
            String itemId = f.get("itemId") instanceof String ? (String) f.get("itemId") : null;
            if (itemId == null) continue;
            first.putIfAbsent(itemId, f);
            if (flag(f.get("primary")) && !primary.containsKey(itemId)) primary.put(itemId, f);
        }
        for (Map<String, Object> f : maps(files)) {
            String itemId = f.get("itemId") instanceof String ? (String) f.get("itemId") : null;
            if (itemId == null) continue;
            Map<String, Object> keep = primary.containsKey(itemId) ? primary.get(itemId) : first.get(itemId);
            f.put("primary", f == keep);
        }
    }

    static String safeItemId(String itemId) {
        String s = itemId == null ? "" : itemId.replaceAll("[^A-Za-z0-9._-]", "_");
        boolean dots = !s.isEmpty();
        for (int k = 0; k < s.length(); k++) if (s.charAt(k) != '.') { dots = false; break; }
        if (s.isEmpty() || dots) s = "item";
        if (s.length() > 80) s = s.substring(0, 80);
        return s;
    }

    static String safePdfName(String original) {
        String base = "file.pdf";
        if (original != null && !original.isEmpty()) {
            String name = original.replace('\\', '/');
            int slash = name.lastIndexOf('/');
            if (slash >= 0) name = name.substring(slash + 1);
            name = name.replaceAll("[\\x00-\\x1f:*?\"<>|]", " ").trim();
            if (!name.isEmpty() && !name.equals(".") && !name.equals("..")) base = name;
        }
        if (!base.toLowerCase(Locale.ROOT).endsWith(".pdf")) base += ".pdf";
        if (base.length() > 120) base = base.substring(0, 116) + ".pdf";
        return base;
    }

    private Path itemDir(String itemId) throws IOException {
        Path root = filesDir.toAbsolutePath().normalize();
        Path dir = root.resolve(safeItemId(itemId)).normalize();
        if (!dir.startsWith(root)) throw new UserError("Invalid reference id");
        Files.createDirectories(dir);
        if (!dir.toRealPath().startsWith(root.toRealPath())) throw new UserError("Invalid reference folder");
        return dir;
    }

    private boolean isManaged(Path path) {
        try {
            Path root = filesDir.toAbsolutePath().normalize();
            Path absolute = path.toAbsolutePath().normalize();
            return absolute.startsWith(root) && !Files.isSymbolicLink(absolute)
                && absolute.getParent().toRealPath().startsWith(root.toRealPath());
        } catch (Exception e) {
            return false;
        }
    }

    private static void assertPdf(byte[] bytes, long max) {
        if (bytes.length > max) throw new UserError("The PDF is too large (300 MB at most)", 413);
        String head = new String(bytes, 0, Math.min(1024, bytes.length), StandardCharsets.ISO_8859_1);
        if (!head.contains("%PDF-")) throw new UserError("This file is not a PDF");
    }

    private static void assertPdf(Path path, long max) throws IOException {
        if (!Files.isRegularFile(path)) throw new UserError("This PDF cannot be found. It may have been moved or renamed.");
        long size = Files.size(path);
        if (size > max) throw new UserError("The PDF is too large (300 MB at most)", 413);
        byte[] head = new byte[(int) Math.min(1024, size)];
        try (InputStream in = Files.newInputStream(path)) {
            int n = in.read(head);
            String text = new String(head, 0, Math.max(0, n), StandardCharsets.ISO_8859_1);
            if (!text.contains("%PDF-")) throw new UserError("This file is not a PDF");
        }
    }

    private static Path absoluteFile(String raw) {
        if (raw == null || raw.trim().isEmpty()) throw new UserError("Choose a PDF");
        Path path;
        try { path = Path.of(raw.trim()); }
        catch (Exception e) { throw new UserError("Choose a PDF"); }
        if (!path.isAbsolute()) throw new UserError("The file path must be a full path on this computer");
        return path;
    }

    private Path uniqueDest(Path dir, String filename) throws IOException {
        String safe = safePdfName(filename);
        Path dest = dir.resolve(safe).normalize();
        if (!dest.startsWith(dir)) throw new UserError("Invalid file name");
        String stem = safe.toLowerCase(Locale.ROOT).endsWith(".pdf") ? safe.substring(0, safe.length() - 4) : safe;
        int n = 2;
        while (Files.exists(dest, LinkOption.NOFOLLOW_LINKS) || Files.exists(pendingFile(dest), LinkOption.NOFOLLOW_LINKS)) {
            dest = dir.resolve(stem + "-" + n + ".pdf").normalize();
            if (!dest.startsWith(dir)) throw new UserError("Invalid file name");
            n++;
        }
        return dest;
    }

    private Path copyInto(String itemId, String filename, Path source) throws IOException {
        Path dest = uniqueDest(itemDir(itemId), filename);
        Path temp = Files.createTempFile(dest.getParent(), ".zotlet-", ".tmp");
        try {
            Files.copy(source, temp, StandardCopyOption.REPLACE_EXISTING);
            try { Files.move(temp, dest, StandardCopyOption.ATOMIC_MOVE); }
            catch (AtomicMoveNotSupportedException e) { Files.move(temp, dest); }
        } finally {
            Files.deleteIfExists(temp);
        }
        return dest;
    }

    private Path writeInto(String itemId, String filename, byte[] bytes) throws IOException {
        Path dest = uniqueDest(itemDir(itemId), filename);
        Store.writeAtomic(dest, bytes, false);
        return dest;
    }

    private static void cleanupDir(Path file) {
        try {
            Path parent = file.getParent();
            if (parent != null && Files.isDirectory(parent)) {
                try (java.util.stream.Stream<Path> list = Files.list(parent)) {
                    if (list.findAny().isEmpty()) Files.deleteIfExists(parent);
                }
            }
        } catch (IOException e) { /* the copy is already gone */ }
    }

    private Map<String, Object> find(Data d, String id) {
        for (Map<String, Object> f : maps(d.files)) if (id.equals(f.get("id"))) return f;
        throw new UserError("PDF not found", 404);
    }

    private Map<String, Object> view(Map<String, Object> f, boolean primary) {
        String path = f.get("path") instanceof String ? (String) f.get("path") : "";
        boolean exists = false;
        try { exists = !path.isEmpty() && Files.isRegularFile(Path.of(path)); } catch (Exception e) { /* missing */ }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", f.get("id"));
        out.put("itemId", f.get("itemId"));
        out.put("mode", f.get("mode"));
        out.put("filename", f.get("filename") instanceof String ? f.get("filename") : "file.pdf");
        out.put("path", path);
        out.put("primary", primary);
        out.put("added", f.get("added"));
        out.put("exists", exists);
        return out;
    }

    private Map<String, Object> primaryOf(Data d, String itemId) {
        ensurePrimary(d.files);
        for (Map<String, Object> f : maps(d.files)) if (itemId.equals(f.get("itemId")) && flag(f.get("primary"))) return f;
        return null;
    }

    /** Metadata only. Recheck and open the file when its turn in the archive arrives. */
    public final class PdfEntry {
        public final String itemId, filename, mode, source;
        private PdfEntry(Map<String, Object> f) {
            itemId = (String) f.get("itemId");
            filename = f.get("filename") instanceof String ? (String) f.get("filename") : "file.pdf";
            mode = f.get("mode") instanceof String ? (String) f.get("mode") : "";
            source = f.get("path") instanceof String ? (String) f.get("path") : "";
        }

        InputStream open() throws IOException {
            boolean copy = "copy".equals(mode);
            Path path;
            try { path = Path.of(source); }
            catch (java.nio.file.InvalidPathException e) { throw new IOException("could not be read"); }
            if (source.isEmpty() || !Files.isRegularFile(path)) throw new IOException(copy ? "stored copy not found" : "linked file not found");
            if (copy && !isManaged(path)) throw new IOException("stored copy is outside the zotlet files folder");
            if (Files.size(path) > MAX_PDF_BYTES) throw new IOException("larger than 300 MB");
            return Files.newInputStream(path);
        }
    }

    public List<PdfEntry> forExport(List<String> itemIds) throws IOException {
        Set<String> want = new HashSet<>(itemIds);
        List<PdfEntry> out = new ArrayList<>();
        synchronized (lock) {
            for (Map<String, Object> f : maps(load().files)) {
                if (want.contains(f.get("itemId"))) out.add(new PdfEntry(f));
            }
        }
        return out;
    }

    /** Records the client can show. Empty when the item has no PDFs. Only items in `itemIds`. */
    public List<Object> publicList(Set<String> itemIds) throws IOException {
        synchronized (lock) {
            Data d = load();
            ensurePrimary(d.files);
            List<Object> out = new ArrayList<>();
            for (Map<String, Object> f : maps(d.files)) {
                if (!(f.get("itemId") instanceof String) || !itemIds.contains(f.get("itemId"))) continue;
                out.add(view(f, flag(f.get("primary"))));
            }
            return out;
        }
    }

    private Map<String, Object> add(String itemId, String mode, String filename, Path stored) throws IOException {
        synchronized (lock) {
            Data d = load();
            ensurePrimary(d.files);
            boolean has = false;
            for (Map<String, Object> f : maps(d.files)) if (itemId.equals(f.get("itemId"))) { has = true; break; }
            Map<String, Object> rec = new LinkedHashMap<>();
            rec.put("id", UUID.randomUUID().toString());
            rec.put("itemId", itemId);
            rec.put("mode", mode);
            rec.put("path", stored.toAbsolutePath().normalize().toString());
            rec.put("filename", safePdfName(filename));
            rec.put("primary", !has);
            rec.put("added", Store.isoTime(now.get()));
            d.files.add(rec);
            ensurePrimary(d.files);
            save(d);
            return Json.obj("file", view(rec, flag(rec.get("primary"))));
        }
    }

    /** Store a copy of bytes the browser already read (a drop). Does not touch any original path. */
    public Map<String, Object> attachBytes(String itemId, String filename, byte[] bytes) throws IOException {
        return attachBytes(itemId, filename, bytes, MAX_PDF_BYTES);
    }

    public Map<String, Object> attachBytes(String itemId, String filename, byte[] bytes, long max) throws IOException {
        assertPdf(bytes, max);
        synchronized (lock) {
            Path stored = writeInto(itemId, filename, bytes);
            try {
                return add(itemId, "copy", filename, stored);
            } catch (RuntimeException | IOException e) {
                Files.deleteIfExists(stored);
                throw e;
            }
        }
    }

    /**
     * Attach a file the native chooser returned. {@code copy} duplicates it under files/;
     * {@code link} records the path and leaves the original where it is.
     */
    public Map<String, Object> attachPath(String itemId, String mode, String rawPath) throws IOException {
        if (!"copy".equals(mode) && !"link".equals(mode)) throw new UserError("Choose whether to store a copy or link the original file");
        Path source = absoluteFile(rawPath);
        assertPdf(source, MAX_PDF_BYTES);
        synchronized (lock) {
            if ("link".equals(mode)) return add(itemId, "link", source.getFileName().toString(), source);
            Path stored = copyInto(itemId, source.getFileName().toString(), source);
            try {
                return add(itemId, "copy", source.getFileName().toString(), stored);
            } catch (RuntimeException | IOException e) {
                Files.deleteIfExists(stored);
                throw e;
            }
        }
    }

    /** Point an existing attachment at a newly chosen file, keeping it a copy or a link. */
    public Map<String, Object> replace(String id, String mode, String rawPath) throws IOException {
        if (!"copy".equals(mode) && !"link".equals(mode)) throw new UserError("Choose whether to store a copy or link the original file");
        Path source = absoluteFile(rawPath);
        assertPdf(source, MAX_PDF_BYTES);
        synchronized (lock) {
            Data d = load();
            Map<String, Object> rec = find(d, id);
            String itemId = (String) rec.get("itemId");
            String oldMode = (String) rec.get("mode");
            String oldPath = rec.get("path") instanceof String ? (String) rec.get("path") : "";
            Path stored = source;
            Path created = null;
            if ("copy".equals(mode)) {
                stored = copyInto(itemId, source.getFileName().toString(), source);
                created = stored;
            }
            try {
                rec.put("mode", mode);
                rec.put("path", stored.toAbsolutePath().normalize().toString());
                rec.put("filename", safePdfName(source.getFileName().toString()));
                ensurePrimary(d.files);
                save(d);
            } catch (RuntimeException | IOException e) {
                if (created != null) Files.deleteIfExists(created);
                throw e;
            }
            if ("copy".equals(oldMode) && !oldPath.isEmpty()) {
                try {
                    Path old = Path.of(oldPath);
                    if (isManaged(old) && !old.toAbsolutePath().normalize().equals(stored.toAbsolutePath().normalize())) {
                        deleteCopy(old);
                    }
                } catch (Exception e) { /* the new file is already recorded */ }
            }
            return Json.obj("file", view(rec, flag(rec.get("primary"))));
        }
    }

    public Map<String, Object> setPrimary(String id) throws IOException {
        synchronized (lock) {
            Data d = load();
            Map<String, Object> rec = find(d, id);
            String itemId = (String) rec.get("itemId");
            for (Map<String, Object> f : maps(d.files)) if (itemId.equals(f.get("itemId"))) f.put("primary", f == rec);
            save(d);
            return Json.obj("file", view(rec, true));
        }
    }

    private boolean deleteCopy(Path path) throws IOException {
        boolean deleted = Files.isRegularFile(path) && Files.deleteIfExists(path);
        Files.deleteIfExists(pendingFile(path));
        revisions.remove(path);
        cleanupDir(path);
        return deleted;
    }

    /** Drop one attachment. A stored copy is deleted; a linked original is not. */
    public Map<String, Object> detach(String id) throws IOException {
        synchronized (lock) {
            Data d = load();
            Map<String, Object> rec = find(d, id);
            boolean deleted = false;
            if ("copy".equals(rec.get("mode")) && rec.get("path") instanceof String) {
                Path path = Path.of((String) rec.get("path"));
                if (isManaged(path)) deleted = deleteCopy(path);
            }
            d.files.remove(rec);
            ensurePrimary(d.files);
            save(d);
            return Json.obj("removed", true, "deletedCopy", deleted);
        }
    }

    /**
     * Forget every attachment of these items. Stored copies are deleted only when {@code deleteCopies}
     * is true. Linked originals are never deleted. Returns how many copy files were removed.
     */
    public int forgetItems(List<String> itemIds, boolean deleteCopies) throws IOException {
        synchronized (lock) {
            Data d = load();
            Set<String> ids = new java.util.HashSet<>(itemIds);
            List<Map<String, Object>> drop = new ArrayList<>();
            List<Path> copies = new ArrayList<>();
            for (Map<String, Object> f : maps(d.files)) {
                if (!(f.get("itemId") instanceof String) || !ids.contains(f.get("itemId"))) continue;
                drop.add(f);
                if (deleteCopies && "copy".equals(f.get("mode")) && f.get("path") instanceof String) {
                    Path path = Path.of((String) f.get("path"));
                    if (isManaged(path)) copies.add(path);
                }
            }
            if (drop.isEmpty()) return 0;
            int deleted = 0;
            for (Path path : copies) if (deleteCopy(path)) deleted++;
            d.files.removeAll(drop);
            save(d);
            return deleted;
        }
    }

    /** Whether one attachment (or the item's primary) has its file present; never opens a dialog or a reader. */
    public Map<String, Object> check(String itemId, String fileId) throws IOException {
        synchronized (lock) {
            Data d = load();
            Map<String, Object> rec;
            if (fileId != null && !fileId.isEmpty()) rec = find(d, fileId);
            else {
                if (itemId == null || itemId.isEmpty()) throw new UserError("This reference has no PDF", 404);
                rec = primaryOf(d, itemId);
                if (rec == null) throw new UserError("This reference has no PDF", 404);
            }
            Map<String, Object> v = view(rec, flag(rec.get("primary")));
            boolean exists = flag(v.get("exists"));
            return Json.obj("ok", exists, "missing", !exists, "file", v);
        }
    }

    /** The bytes handed to the in-app PDF reader. A stored copy must live under files/. */
    public static final class PdfBytes {
        public final String id, itemId, filename, mode;
        public final byte[] bytes;
        PdfBytes(String id, String itemId, String filename, String mode, byte[] bytes) {
            this.id = id;
            this.itemId = itemId;
            this.filename = filename;
            this.mode = mode;
            this.bytes = bytes;
        }
    }

    public PdfBytes readBytes(String id) throws IOException {
        if (id == null || id.isEmpty()) throw new UserError("Missing PDF id");
        Map<String, Object> rec;
        synchronized (lock) {
            Data d = load();
            rec = find(d, id);
        }
        String itemId = rec.get("itemId") instanceof String ? (String) rec.get("itemId") : "";
        String filename = rec.get("filename") instanceof String ? (String) rec.get("filename") : "file.pdf";
        String mode = rec.get("mode") instanceof String ? (String) rec.get("mode") : "";
        String raw = rec.get("path") instanceof String ? (String) rec.get("path") : "";
        if (raw.isEmpty()) throw new UserError("This PDF cannot be found. It may have been moved or renamed.", 404);
        Path path;
        try { path = Path.of(raw); } catch (Exception e) { throw new UserError("This PDF cannot be found. It may have been moved or renamed.", 404); }
        if (!Files.isRegularFile(path)) throw new UserError("This PDF cannot be found. It may have been moved or renamed.", 404);
        if ("copy".equals(mode) && !isManaged(path)) throw new UserError("The stored copy is outside the zotlet files folder");
        try {
            if (Files.size(path) > MAX_PDF_BYTES) throw new UserError("The PDF is too large (300 MB at most)", 413);
            return new PdfBytes(id, itemId, filename, mode, Files.readAllBytes(path));
        } catch (NoSuchFileException e) {
            throw new UserError("This PDF cannot be found. It may have been moved or renamed.", 404);
        }
    }

    // Pending and PDF writes use different connections. An older response must never clear a
    // newer recovery file, nor may a late recovery POST resurrect an already baked revision.
    private final Map<Path, Revision> revisions = new LinkedHashMap<>();
    private static final class Revision {
        final String session;
        final long seq;
        final boolean baked;
        Revision(String value, boolean baked) {
            int colon = value.lastIndexOf(':');
            session = value.substring(0, colon);
            seq = Long.parseLong(value.substring(colon + 1));
            this.baked = baked;
        }
    }

    private boolean stale(Path path, String value, boolean baked) {
        if (value == null) return false; // older readers
        if (!value.matches("[a-zA-Z0-9-]{1,64}:[0-9]{1,16}")) throw new UserError("Invalid save revision");
        Revision next = new Revision(value, baked), prev = revisions.get(path);
        return prev != null && prev.session.equals(next.session)
            && (prev.seq > next.seq || (prev.seq == next.seq && prev.baked && !baked));
    }

    private void remember(Path path, String value, boolean baked) {
        if (value == null) revisions.remove(path);
        else revisions.put(path, new Revision(value, baked));
    }

    /** Replace a stored copy's bytes atomically. Linked files are never modified or deleted. */
    public Map<String, Object> overwriteCopy(String id, byte[] bytes) throws IOException {
        return overwriteCopy(id, bytes, null);
    }

    Map<String, Object> overwriteCopy(String id, byte[] bytes, String revision) throws IOException {
        assertPdf(bytes, MAX_PDF_BYTES);
        synchronized (lock) {
            Map<String, Object> rec = copyRecord(id);
            Path path = Path.of((String) rec.get("path"));
            if (!Files.isRegularFile(path)) throw new UserError("This PDF cannot be found. It may have been moved or renamed.", 404);
            if (stale(path, revision, true)) return Json.obj("ok", true, "superseded", true);
            Store.writeAtomic(path, bytes, false);
            Files.deleteIfExists(pendingFile(path));
            remember(path, revision, true);
            return Json.obj("ok", true, "file", view(rec, flag(rec.get("primary"))));
        }
    }

    /** The stored copy an in-place save or pending notes are about. Copies only; a link is never written. */
    private Map<String, Object> copyRecord(String id) throws IOException {
        if (id == null || id.isEmpty()) throw new UserError("Missing PDF id");
        Data d = load();
        Map<String, Object> rec = find(d, id);
        if (!"copy".equals(rec.get("mode"))) throw new UserError("Only stored copies can be changed in place. Linked files are never modified.");
        String raw = rec.get("path") instanceof String ? (String) rec.get("path") : "";
        if (raw.isEmpty()) throw new UserError("This PDF cannot be found. It may have been moved or renamed.", 404);
        Path path;
        try { path = Path.of(raw); } catch (Exception e) { throw new UserError("This PDF cannot be found. It may have been moved or renamed.", 404); }
        if (!isManaged(path)) throw new UserError("The stored copy is outside the zotlet files folder");
        return rec;
    }

    private Path pendingTarget(String id) throws IOException {
        Map<String, Object> rec = copyRecord(id);
        Path path = Path.of((String) rec.get("path"));
        if (!Files.isRegularFile(path)) throw new UserError("This PDF cannot be found. It may have been moved or renamed.", 404);
        return path;
    }

    /** Notes the reader could not write into the PDF yet: <file>.pending.json, next to the stored copy. */
    public static Path pendingFile(Path pdf) { return pdf.resolveSibling(pdf.getFileName() + ".pending.json"); }

    /** Up to 10 MB of notes kept beside a stored copy until the reader can bake them into the PDF. */
    public void writePending(String id, byte[] json) throws IOException {
        writePending(id, json, null);
    }

    void writePending(String id, byte[] json, String revision) throws IOException {
        if (json.length > 10_000_000L) throw new UserError("Request is too large", 413);
        synchronized (lock) {
            Path path = pendingTarget(id);
            if (stale(path, revision, false)) return;
            Path file = pendingFile(path);
            if (Files.isSymbolicLink(file)) throw new UserError("Invalid pending notes path");
            Store.writeAtomic(file, json, true);
            remember(path, revision, false);
        }
    }

    /** The pending notes of a stored copy, or null when there are none. */
    public byte[] readPending(String id) throws IOException {
        synchronized (lock) {
            Path file = pendingFile(pendingTarget(id));
            return Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) ? Files.readAllBytes(file) : null;
        }
    }

    /** Open the primary PDF. A missing file is reported; the opener is not called. */
    public Map<String, Object> open(String itemId, Opener opener) throws Exception {
        Map<String, Object> rec;
        Path path;
        synchronized (lock) {
            Data d = load();
            rec = primaryOf(d, itemId);
            if (rec == null) throw new UserError("This reference has no PDF", 404);
            path = rec.get("path") instanceof String ? Path.of((String) rec.get("path")) : Path.of("");
            if (!Files.isRegularFile(path)) return Json.obj("ok", false, "missing", true, "file", view(rec, true));
        }
        opener.open(path);
        return Json.obj("ok", true, "file", view(rec, true));
    }
}
