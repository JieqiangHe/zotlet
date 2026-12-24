package zotlet;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;

import static zotlet.Json.list;
import static zotlet.Json.map;

/**
 * File-based persistence for the library (CSL-JSON array) and topics (port of src/store.js).
 *
 * library.json   — an array of CSL-JSON items. Item IDs are never changed and fields zotlet does
 *                  not know about are written back untouched. Topic membership is not stored here.
 * web-state.json — { version, projects: [{ id, name, itemIds, created, parent? }], activeTopic?, … }.
 *                  Topics are one tree (the old flat projects). A missing parent is a top-level
 *                  topic, so an older library opens unchanged. Unknown top-level keys and unknown
 *                  topic keys are preserved.
 *
 * Every mutation re-reads the files, applies the change and writes atomically (temp file +
 * rename), serialized by one lock, so edits made by the CLI in between are never lost.
 */
public final class Store {
    public final Path dir, libraryFile, stateFile;
    private final Supplier<Instant> now;
    private final Object lock = new Object();

    private static final DateTimeFormatter ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);

    public static Path dataDir() {
        String home = System.getenv("ZOTLET_HOME");
        return Paths.get(home != null && !home.isEmpty() ? home : System.getProperty("user.home"), ".zotlet");
    }

    public Store(Path dir) { this(dir, null, Instant::now); }

    public Store(Path dir, Path libraryFile, Supplier<Instant> now) {
        this.dir = dir;
        String env = System.getenv("ZOTLET_LIB");
        this.libraryFile = libraryFile != null ? libraryFile : env != null && !env.isEmpty() ? Paths.get(env) : dir.resolve("library.json");
        this.stateFile = dir.resolve("web-state.json");
        this.now = now;
    }

    public static String isoTime(Instant t) { return ISO.format(t); }

    private static Object readJSON(Path file, Object fallback) throws IOException {
        String text;
        try { text = new String(Files.readAllBytes(file), StandardCharsets.UTF_8); }
        catch (NoSuchFileException e) { return fallback; }
        if (text.startsWith("﻿")) text = text.substring(1);
        if (Text.trim(text).isEmpty()) return fallback;
        try { return Json.parse(text); }
        catch (Json.ParseException e) { throw new IOException(file + " is not valid JSON. Fix or move it, then reload."); }
    }

    static void writeAtomic(Path file, byte[] bytes, boolean privateFile) throws IOException {
        Path target = file;
        try { target = file.toRealPath(); } catch (NoSuchFileException e) { /* new file */ }
        Path parent = target.toAbsolutePath().getParent();
        Files.createDirectories(parent);
        Path temp = parent.resolve("." + target.getFileName() + "." + UUID.randomUUID() + ".tmp");
        try {
            Files.write(temp, bytes);
            if (privateFile) {
                try { Files.setPosixFilePermissions(temp, PosixFilePermissions.fromString("rw-------")); } catch (UnsupportedOperationException e) { /* Windows */ }
            }
            try { Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE); }
            catch (AtomicMoveNotSupportedException e) { Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING); }
        } finally {
            Files.deleteIfExists(temp);
        }
    }

    private static void writeJSON(Path file, Object value) throws IOException {
        writeAtomic(file, (Json.pretty(value) + "\n").getBytes(StandardCharsets.UTF_8), true);
    }

    static boolean sameDOI(Object a, Object b) {
        return Json.truthy(a) && Json.truthy(b) && Text.lower(Metadata.normalizeDOI(a)).equals(Text.lower(Metadata.normalizeDOI(b)));
    }

    public static Map<String, Object> findDuplicate(List<Object> items, Map<String, Object> item) {
        for (Object o : items) {
            Map<String, Object> entry = map(o);
            if (entry == null) continue;
            if (Json.truthy(item.get("DOI")) && sameDOI(entry.get("DOI"), item.get("DOI"))) return entry;
            if (Json.truthy(item.get("PMID")) && Json.truthy(entry.get("PMID")) && Json.jsString(entry.get("PMID")).equals(Json.jsString(item.get("PMID")))) return entry;
        }
        return null;
    }

    private static String cleanName(Object name) {
        if (!(name instanceof String) || Text.trim((String) name).isEmpty()) throw new UserError("Enter a project name");
        String value = Text.squash((String) name);
        if (value.length() > 120) throw new UserError("Project names are limited to 120 characters");
        return value;
    }

    /** Parent id, or null when this topic sits at the top of the tree. */
    static String parentOf(Map<String, Object> project) {
        Object parent = project.get("parent");
        return parent instanceof String && !((String) parent).isEmpty() ? (String) parent : null;
    }

    /** This topic and every topic under it. Cycles stop; they do not loop. */
    static Set<String> subtreeIds(List<Map<String, Object>> projects, String root) {
        Set<String> ids = new LinkedHashSet<>();
        if (root == null) return ids;
        ids.add(root);
        boolean grew = true;
        while (grew) {
            grew = false;
            for (Map<String, Object> p : projects) {
                String parent = parentOf(p);
                if (parent != null && ids.contains(parent) && ids.add((String) p.get("id"))) grew = true;
            }
        }
        return ids;
    }

    /** Item ids that belong to the subtree and to no topic outside it. */
    static List<String> exclusiveItemIds(List<Map<String, Object>> projects, Set<String> subtree, Set<String> known) {
        Set<String> inside = new LinkedHashSet<>();
        Set<String> outside = new HashSet<>();
        for (Map<String, Object> p : projects) {
            Set<String> bucket = subtree.contains(p.get("id")) ? inside : outside;
            for (Object id : list(p.get("itemIds"))) if (id instanceof String && known.contains(id)) bucket.add((String) id);
        }
        inside.removeAll(outside);
        return new ArrayList<>(inside);
    }

    /** The two files, loaded. */
    public static final class Data {
        public List<Object> items;
        public Map<String, Object> state;
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> projects() { return (List<Map<String, Object>>) (List<?>) list(state.get("projects")); }
    }

    private Data load() throws IOException {
        Object items = readJSON(libraryFile, new ArrayList<>());
        if (!(items instanceof List)) throw new IOException(libraryFile + " must contain a JSON array of CSL items");
        Object state = readJSON(stateFile, new LinkedHashMap<>());
        if (!(state instanceof Map)) throw new IOException(stateFile + " must contain a JSON object");
        Map<String, Object> s = map(state);
        if (s.get("version") == null) s.put("version", 1L);
        List<Object> projects = new ArrayList<>();
        if (s.get("projects") instanceof List) for (Object p : list(s.get("projects"))) if (map(p) != null && map(p).get("id") instanceof String) projects.add(p);
        s.put("projects", projects);
        for (Object o : projects) {
            Map<String, Object> p = map(o);
            if (!(p.get("name") instanceof String) || Text.trim((String) p.get("name")).isEmpty()) p.put("name", "Untitled");
            List<Object> ids = new ArrayList<>();
            if (p.get("itemIds") instanceof List) {
                Set<String> seen = new LinkedHashSet<>();
                for (Object id : list(p.get("itemIds"))) if (id instanceof String) seen.add((String) id);
                ids.addAll(seen);
            }
            p.put("itemIds", ids);
        }
        // Older libraries have no parent: those records stay top-level topics. A parent that does not
        // exist, and a parent chain that loops, is dropped so the tree can be walked.
        Map<String, Map<String, Object>> byId = new LinkedHashMap<>();
        for (Object o : projects) byId.put((String) map(o).get("id"), map(o));
        for (Map<String, Object> p : byId.values()) {
            String parent = parentOf(p);
            if (parent != null && !byId.containsKey(parent)) p.remove("parent");
        }
        for (Map<String, Object> p : byId.values()) {
            Set<String> seen = new HashSet<>();
            Map<String, Object> cur = p;
            while (cur != null) {
                if (!seen.add((String) cur.get("id"))) { p.remove("parent"); break; }
                String parent = parentOf(cur);
                cur = parent == null ? null : byId.get(parent);
            }
        }
        // When each reference was imported: { itemId: ISO time }. Kept here so library.json stays CSL-JSON.
        if (s.containsKey("added") && !(s.get("added") instanceof Map)) s.put("added", new LinkedHashMap<>());
        Data d = new Data();
        d.items = list(items);
        d.state = s;
        return d;
    }

    public interface Change<T> { T apply(Data d) throws IOException; }

    /** Runs `change` against freshly loaded data and writes back only what changed. */
    public <T> T mutate(Change<T> change) throws IOException {
        synchronized (lock) {
            Data d = load();
            String beforeItems = Json.stringify(d.items), beforeState = Json.stringify(d.state);
            T result = change.apply(d);
            if (!Json.stringify(d.items).equals(beforeItems)) writeJSON(libraryFile, d.items);
            if (!Json.stringify(d.state).equals(beforeState)) writeJSON(stateFile, d.state);
            return result;
        }
    }

    static Set<String> usedIds(List<Object> items) {
        Set<String> ids = new HashSet<>();
        for (Object o : items) {
            Map<String, Object> i = map(o);
            if (i != null && i.get("id") != null) ids.add(Json.jsString(i.get("id")));
        }
        return ids;
    }

    private static Map<String, Object> project(Data d, Object id) {
        for (Map<String, Object> p : d.projects()) if (p.get("id").equals(id)) return p;
        throw new UserError("Project not found", 404);
    }

    private Map<String, Object> snapshotOf(Data d) {
        // Items without a usable id cannot be addressed; give them a view-only key.
        Set<String> ids = usedIds(d.items);
        List<Object> visible = new ArrayList<>();
        Set<String> known = new HashSet<>();
        for (Object o : d.items) {
            Map<String, Object> item = map(o);
            if (item == null) continue;
            if (!(item.get("id") instanceof String) || ((String) item.get("id")).isEmpty()) {
                Map<String, Object> copy = new LinkedHashMap<>(item);
                copy.put("id", item.get("id") != null ? Json.jsString(item.get("id")) : Metadata.citationKey(item, ids));
                item = copy;
            }
            visible.add(item);
            known.add((String) item.get("id"));
        }
        List<Object> projects = new ArrayList<>();
        Set<String> topicIds = new HashSet<>();
        for (Map<String, Object> p : d.projects()) {
            List<Object> itemIds = new ArrayList<>();
            for (Object id : list(p.get("itemIds"))) if (known.contains(id)) itemIds.add(id);
            // parent is omitted when this topic is top-level, so an old flat list keeps its shape.
            Map<String, Object> row = Json.obj("id", p.get("id"), "name", p.get("name"), "created", Json.truthy(p.get("created")) ? p.get("created") : null, "itemIds", itemIds);
            String parent = parentOf(p);
            if (parent != null) row.put("parent", parent);
            projects.add(row);
            topicIds.add((String) p.get("id"));
        }
        Map<String, Object> added = new LinkedHashMap<>();
        Map<String, Object> stored = map(d.state.get("added"));
        if (stored != null) for (Map.Entry<String, Object> e : stored.entrySet()) if (known.contains(e.getKey()) && e.getValue() instanceof String) added.put(e.getKey(), e.getValue());
        Map<String, Object> snap = Json.obj("items", visible, "projects", projects, "added", added,
            "paths", Json.obj("library", libraryFile.toString(), "state", stateFile.toString()));
        Object active = d.state.get("activeTopic");
        if (active instanceof String && topicIds.contains(active)) snap.put("activeTopic", active);
        return snap;
    }

    public Map<String, Object> snapshot() throws IOException {
        synchronized (lock) { return snapshotOf(load()); }
    }

    @SuppressWarnings("unchecked")
    public List<Map<String, Object>> visibleItems() throws IOException {
        return (List<Map<String, Object>>) (List<?>) list(snapshot().get("items"));
    }

    private static String titleKey(Map<String, Object> item) {
        String title = Picker.plain(item.get("title")).toLowerCase(java.util.Locale.ROOT).replaceAll("[\\p{P}\\p{Z}\\s]+", "");
        Map<String, Object> issued = map(item.get("issued"));
        List<Object> dp = issued == null ? null : list(issued.get("date-parts"));
        List<Object> first = dp == null || dp.isEmpty() ? null : list(dp.get(0));
        return title + "|" + (first == null || first.isEmpty() ? "" : Json.jsString(first.get(0)));
    }

    /** Add normalized items; duplicates (same DOI or PMID) are reported, not added. Each result: { status, id, item }. */
    public List<Map<String, Object>> addItems(List<Map<String, Object>> newItems, String projectId) throws IOException {
        return addItems(newItems, projectId, false);
    }

    /** File imports also match records without identifiers by title and year, under the same write lock. */
    List<Map<String, Object>> addItems(List<Map<String, Object>> newItems, String projectId, boolean matchTitle) throws IOException {
        return mutate(d -> {
            Map<String, Object> target = projectId != null ? project(d, projectId) : null;
            Set<String> ids = usedIds(d.items);
            List<Map<String, Object>> out = new ArrayList<>();
            Map<String, Map<String, Object>> known = new LinkedHashMap<>();
            if (matchTitle) for (Object raw : d.items) {
                Map<String, Object> existing = map(raw);
                if (existing != null && existing.get("id") != null) known.putIfAbsent(titleKey(existing), existing);
            }
            Map<String, Object> added = map(d.state.get("added"));
            Map<String, Object> next = null;
            for (Map<String, Object> incoming : newItems) {
                String key = matchTitle ? titleKey(incoming) : null;
                Map<String, Object> duplicate = matchTitle && !incoming.containsKey("DOI") && !incoming.containsKey("PMID")
                    ? known.get(key) : findDuplicate(d.items, incoming);
                Map<String, Object> item = duplicate;
                if (item == null) {
                    Map<String, Object> fields = new LinkedHashMap<>(incoming);
                    fields.remove("id");
                    item = new LinkedHashMap<>();
                    item.put("id", Metadata.citationKey(fields, ids));
                    item.putAll(fields);
                    ids.add((String) item.get("id"));
                    d.items.add(item);
                    if (next == null) next = added == null ? new LinkedHashMap<>() : new LinkedHashMap<>(added);
                    next.put((String) item.get("id"), isoTime(now.get()));
                    d.state.put("added", next);
                }
                if (matchTitle) known.putIfAbsent(key, item);
                String id = Json.jsString(item.get("id"));
                if (target != null && !list(target.get("itemIds")).contains(id)) list(target.get("itemIds")).add(id);
                out.add(Json.obj("status", duplicate != null ? "duplicate" : "added", "id", id, "item", item));
            }
            return out;
        });
    }

    /** Merge `fields` into an item. null removes a field; unknown fields are kept. */
    public Map<String, Object> updateItem(String id, Map<String, Object> fields) throws IOException {
        return mutate(d -> {
            int index = -1;
            for (int k = 0; k < d.items.size(); k++) { Map<String, Object> i = map(d.items.get(k)); if (i != null && id.equals(i.get("id"))) { index = k; break; } }
            if (index < 0) throw new UserError("Reference not found", 404);
            Map<String, Object> next = new LinkedHashMap<>(map(d.items.get(index)));
            for (Map.Entry<String, Object> e : fields.entrySet()) {
                if (e.getKey().equals("id")) continue;
                if (e.getValue() == null) next.remove(e.getKey());
                else next.put(e.getKey(), e.getValue());
            }
            List<Object> others = new ArrayList<>(d.items);
            others.remove(index);
            Map<String, Object> duplicate = findDuplicate(others, next);
            if (duplicate != null) throw new UserError("That DOI/PMID already belongs to \"" + Json.jsString(duplicate.get("id")) + "\"", 409);
            d.items.set(index, next);
            return next;
        });
    }

    public Map<String, Object> deleteItems(List<String> ids) throws IOException {
        Set<String> remove = new HashSet<>(ids);
        return mutate(d -> {
            int before = d.items.size();
            for (Iterator<Object> it = d.items.iterator(); it.hasNext(); ) {
                Map<String, Object> i = map(it.next());
                if (i != null && i.get("id") instanceof String && remove.contains(i.get("id"))) it.remove();
            }
            for (Map<String, Object> p : d.projects()) list(p.get("itemIds")).removeIf(remove::contains);
            Map<String, Object> added = map(d.state.get("added"));
            if (added != null) for (String id : remove) added.remove(id);
            return Json.obj("removed", (long) (before - d.items.size()));
        });
    }

    public Map<String, Object> createProject(Object name) throws IOException { return createProject(name, null); }

    /** `parentId` null or empty creates a top-level topic. A child is filed under that topic. */
    public Map<String, Object> createProject(Object name, Object parentId) throws IOException {
        return mutate(d -> {
            String value = cleanName(name);
            for (Map<String, Object> p : d.projects()) if (Text.lower((String) p.get("name")).equals(Text.lower(value))) throw new UserError("A project named \"" + value + "\" already exists", 409);
            String parent = parentRef(d, parentId);
            Map<String, Object> p = Json.obj("id", UUID.randomUUID().toString(), "name", value, "itemIds", new ArrayList<>(), "created", isoTime(now.get()));
            if (parent != null) p.put("parent", parent);
            list(d.state.get("projects")).add(p);
            return p;
        });
    }

    /** Empty or missing means top-level. Anything else must be an existing topic. */
    private static String parentRef(Data d, Object parentId) {
        if (!(parentId instanceof String) || ((String) parentId).isEmpty()) return null;
        project(d, parentId);
        return (String) parentId;
    }

    public Map<String, Object> renameProject(Object id, Object name) throws IOException {
        return mutate(d -> {
            Map<String, Object> p = project(d, id);
            String value = cleanName(name);
            for (Map<String, Object> x : d.projects()) if (x != p && Text.lower((String) x.get("name")).equals(Text.lower(value))) throw new UserError("A project named \"" + value + "\" already exists", 409);
            p.put("name", value);
            return p;
        });
    }

    public Map<String, Object> deleteProject(Object id) throws IOException { return deleteProject(id, false); }

    /**
     * Removes the topic and every topic under it. Items stay in the library unless `deleteItems`
     * is set, and then only items that would belong to no remaining topic are removed. An item that
     * also belongs to a topic outside this subtree is never removed.
     */
    public Map<String, Object> deleteProject(Object id, boolean deleteItems) throws IOException {
        return mutate(d -> {
            Map<String, Object> node = project(d, id);
            Set<String> subtree = subtreeIds(d.projects(), (String) node.get("id"));
            List<String> exclusive = deleteItems ? exclusiveItemIds(d.projects(), subtree, usedIds(d.items)) : new ArrayList<>();
            if (!exclusive.isEmpty()) {
                Set<String> drop = new HashSet<>(exclusive);
                for (Iterator<Object> it = d.items.iterator(); it.hasNext(); ) {
                    Map<String, Object> i = map(it.next());
                    if (i != null && i.get("id") instanceof String && drop.contains(i.get("id"))) it.remove();
                }
                for (Map<String, Object> p : d.projects()) list(p.get("itemIds")).removeIf(drop::contains);
                Map<String, Object> added = map(d.state.get("added"));
                if (added != null) for (String itemId : drop) added.remove(itemId);
            }
            list(d.state.get("projects")).removeIf(p -> subtree.contains(map(p).get("id")));
            if (d.state.get("activeProject") instanceof String && subtree.contains(d.state.get("activeProject"))) d.state.put("activeProject", null);
            if (d.state.get("activeTopic") instanceof String && subtree.contains(d.state.get("activeTopic"))) d.state.remove("activeTopic");
            Map<String, Object> out = Json.obj("ok", true);
            if (deleteItems) out.put("deletedIds", new ArrayList<Object>(exclusive));
            return out;
        });
    }

    /**
     * Moves a topic under `parentId` (null or empty: top level) at `index` among its new siblings.
     * A missing index appends. A topic cannot be moved under itself.
     */
    public Map<String, Object> moveProject(Object id, Object parentId, Object index) throws IOException {
        return mutate(d -> {
            Map<String, Object> node = project(d, id);
            String parent = parentRef(d, parentId);
            if (parent != null && subtreeIds(d.projects(), (String) node.get("id")).contains(parent)) throw new UserError("A topic cannot be moved into itself");
            if (parent == null) node.remove("parent");
            else node.put("parent", parent);
            List<Object> projects = list(d.state.get("projects"));
            projects.remove(node);
            List<Object> siblings = new ArrayList<>();
            for (Object o : projects) if (parent == null ? parentOf(map(o)) == null : parent.equals(parentOf(map(o)))) siblings.add(o);
            int at = index instanceof Number ? ((Number) index).intValue() : siblings.size();
            if (at < 0) at = 0;
            if (at > siblings.size()) at = siblings.size();
            int pos = at == siblings.size()
                ? (siblings.isEmpty() ? projects.size() : projects.indexOf(siblings.get(siblings.size() - 1)) + 1)
                : projects.indexOf(siblings.get(at));
            projects.add(pos, node);
            return node;
        });
    }

    /** The topic the citation picker opens on. Empty clears it (the whole library). */
    public Map<String, Object> selectTopic(Object id) throws IOException {
        return mutate(d -> {
            if (!(id instanceof String) || ((String) id).isEmpty()) {
                d.state.remove("activeTopic");
                return Json.obj("ok", true, "id", null);
            }
            project(d, id);
            d.state.put("activeTopic", id);
            return Json.obj("ok", true, "id", id);
        });
    }

    public Map<String, Object> addToProject(Object id, List<String> itemIds) throws IOException {
        return mutate(d -> {
            Map<String, Object> p = project(d, id);
            Set<String> known = usedIds(d.items);
            long added = 0;
            for (String itemId : itemIds) if (known.contains(itemId) && !list(p.get("itemIds")).contains(itemId)) { list(p.get("itemIds")).add(itemId); added++; }
            return Json.obj("added", added);
        });
    }

    public Map<String, Object> removeFromProject(Object id, List<String> itemIds) throws IOException {
        return mutate(d -> {
            Map<String, Object> p = project(d, id);
            Set<String> remove = new HashSet<>(itemIds);
            int before = list(p.get("itemIds")).size();
            list(p.get("itemIds")).removeIf(remove::contains);
            return Json.obj("removed", (long) (before - list(p.get("itemIds")).size()));
        });
    }
}
