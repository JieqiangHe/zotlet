package zotlet;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.stream.Stream;

/**
 * WPS Office (文字), without Zotero: zotlet's own JS add-in (java/wps/) adds a zotlet tab to WPS.
 * The add-in speaks Zotero's HTTP citing protocol to zotlet (127.0.0.1:23119) and edits the document
 * exactly like Zotero's Word plugin does (ADDIN fields, ZOTERO_PREF_n custom document properties), so
 * a .docx round-trips between Word and WPS and opens in Zotero.
 *
 * Installing = copying java/wps to <jsaddons>/zotlet_&lt;version&gt;/ and registering it in the
 * jsaddons folder's publish.xml (the list WPS reads at start). Other add-ins in that file are left
 * as they are. The add-in is also served by zotlet itself (http://127.0.0.1:&lt;port&gt;/wps/), which is
 * the url WPS loads, so an update of zotlet is picked up without copying files again.
 */
public final class Wps {
    private Wps() {}

    public static final class Install {
        public final boolean ok;
        public final String message;
        Install(boolean ok, String message) { this.ok = ok; this.message = message; }
    }

    private static final String OS = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
    static final boolean MAC = OS.startsWith("mac");

    /**
     * Where WPS keeps its JS add-ins on this computer, or null when WPS is not installed.
     * ZOTLET_WPS_ADDONS_DIR overrides it (tests). `explicit`: the user ran `zotlet wps-install`, so on
     * Windows and Linux the folder is created even when WPS has not written there yet.
     */
    public static Path addonsDir(boolean explicit) {
        String forced = System.getenv("ZOTLET_WPS_ADDONS_DIR");
        if (forced != null && !forced.trim().isEmpty()) return Paths.get(forced.trim());
        Path home = Paths.get(System.getProperty("user.home"));
        if (MAC) {
            Path container = home.resolve("Library").resolve("Containers").resolve("com.kingsoft.wpsoffice.mac");
            if (Files.isDirectory(container)) return container.resolve("Data").resolve(".kingsoft").resolve("wps").resolve("jsaddons");
            Path plain = home.resolve(".kingsoft");
            if (Files.isDirectory(plain)) return plain.resolve("wps").resolve("jsaddons");
            return null;
        }
        if (OS.startsWith("windows")) {
            String appData = System.getenv("APPDATA");
            if (appData == null || appData.isEmpty()) return null;
            Path kingsoft = Paths.get(appData).resolve("kingsoft");
            return explicit || Files.isDirectory(kingsoft) ? kingsoft.resolve("wps").resolve("jsaddons") : null;
        }
        Path local = home.resolve(".local").resolve("share").resolve("Kingsoft");
        return explicit || Files.isDirectory(local) ? local.resolve("wps").resolve("jsaddons") : null;
    }

    /**
     * Put the add-in where WPS loads it. `port` is the port zotlet's web app runs on (the add-in is
     * served from there). Nothing is written when the same version is already in place.
     */
    public static Install install(Home home, int port, boolean explicit) {
        Path dir = addonsDir(explicit);
        if (dir == null) return new Install(false, "WPS Office was not found (open WPS once, then start zotlet again)");
        Path source = home.wps;
        if (!Files.isRegularFile(source.resolve("index.html"))) return new Install(false, "the WPS add-in is missing from zotlet (" + source + ")");
        String version = Version.current();
        Path target = dir.resolve("zotlet_" + version);
        String entry = entry(port, version);
        try {
            if (Files.isDirectory(target) && sameTree(source, target) && listHas(dir.resolve("publish.xml"), entry)
                && (!Files.isRegularFile(dir.resolve("jsplugins.xml")) || listHas(dir.resolve("jsplugins.xml"), entry))) {
                return new Install(true, "the zotlet tab is already installed in WPS (" + target + ")");
            }
            Files.createDirectories(dir);
            deleteTree(target);
            removeOld(dir);
            copyTree(source, target);
            writeList(dir.resolve("publish.xml"), entry);
            // Some WPS versions read jsplugins.xml as well; keep it in step only when it is there.
            if (Files.isRegularFile(dir.resolve("jsplugins.xml"))) writeList(dir.resolve("jsplugins.xml"), entry);
            if (MAC) Proc.spawn(java.util.Arrays.asList("/usr/bin/xattr", "-dr", "com.apple.quarantine", target.toString()));
            return new Install(true, "installed the zotlet tab in WPS (" + target + "). Restart WPS to see it.");
        } catch (IOException e) {
            return new Install(false, "could not install the WPS add-in into " + dir + " (" + e.getMessage() + ")");
        }
    }

    public static String entry(int port, String version) {
        return "<jsplugin name=\"zotlet\" type=\"wps\" url=\"http://127.0.0.1:" + port + "/wps/\" version=\"" + version + "\" enable=\"enable_dev\" install=\"null\"/>";
    }

    /** Every zotlet_* folder in the jsaddons folder goes (the new copy is written afterwards). */
    public static void removeOld(Path dir) throws IOException {
        try (Stream<Path> listing = Files.list(dir)) {
            for (Path p : (Iterable<Path>) listing.filter(p -> p.getFileName().toString().startsWith("zotlet_"))::iterator) deleteTree(p);
        }
    }

    public static void deleteTree(Path root) throws IOException {
        if (!Files.exists(root)) return;
        try (Stream<Path> walk = Files.walk(root)) {
            for (Path p : (Iterable<Path>) walk.sorted(Comparator.reverseOrder())::iterator) Files.deleteIfExists(p);
        }
    }

    public static void copyTree(Path from, Path to) throws IOException {
        try (Stream<Path> walk = Files.walk(from)) {
            for (Path p : (Iterable<Path>) walk::iterator) {
                Path target = to.resolve(from.relativize(p).toString());
                if (Files.isDirectory(p)) Files.createDirectories(target);
                else {
                    Files.createDirectories(target.getParent());
                    Files.copy(p, target, StandardCopyOption.REPLACE_EXISTING);
                }
            }
        }
    }

    /** The same files (and no others) with the same bytes (the add-in folder against zotlet's copy). */
    public static boolean sameTree(Path a, Path b) {
        List<String> names = new ArrayList<>();
        try (Stream<Path> walk = Files.walk(a)) {
            for (Path p : (Iterable<Path>) walk::iterator) {
                if (Files.isDirectory(p)) continue;
                String name = a.relativize(p).toString();
                names.add(name);
                Path other = b.resolve(name);
                if (!Files.isRegularFile(other) || Files.size(other) != Files.size(p) || !java.util.Arrays.equals(Files.readAllBytes(p), Files.readAllBytes(other))) return false;
            }
        } catch (IOException e) { return false; }
        try (Stream<Path> walk = Files.walk(b)) {
            for (Path p : (Iterable<Path>) walk::iterator) if (!Files.isDirectory(p) && !names.contains(b.relativize(p).toString())) return false;
        } catch (IOException e) { return false; }
        return true;
    }

    // zotlet's own entry in an add-in list: self-closing (what zotlet writes) or with a closing tag. The
    // self-closing form is removed first, so the paired one cannot run from a self-closing entry on to
    // another add-in's closing tag.
    private static final java.util.regex.Pattern OWN_SELF = java.util.regex.Pattern.compile(
        "<jsplugin\\b[^>]*?\\bname\\s*=\\s*([\\\"])zotlet\\1[^>]*/>");
    private static final java.util.regex.Pattern OWN_PAIRED = java.util.regex.Pattern.compile(
        "<jsplugin\\b[^>]*?\\bname\\s*=\\s*([\\\"])zotlet\\1[^>]*>.*?</jsplugin\\s*>", java.util.regex.Pattern.DOTALL);

    /** True when the add-in list already has exactly this zotlet entry. */
    public static boolean listHas(Path file, String entry) throws IOException {
        if (!Files.isRegularFile(file)) return false;
        return Files.readString(file, StandardCharsets.UTF_8).contains(entry);
    }

    public static void writeList(Path file, String entry) throws IOException {
        Files.createDirectories(file.getParent());
        String old = Files.isRegularFile(file) ? Files.readString(file, StandardCharsets.UTF_8) : null;
        Path temp = file.resolveSibling(file.getFileName() + ".zotlet-tmp");
        Files.writeString(temp, mergeList(old, entry, file.getFileName().toString()), StandardCharsets.UTF_8);
        Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    /**
     * The add-in list with zotlet's entry: a new file is a small XML document; an existing one keeps
     * every other add-in byte for byte, only zotlet's own entry is replaced. Throws when the existing
     * file is not a WPS add-in list (it is then never written).
     */
    public static String mergeList(String xml, String entry, String fileName) throws IOException {
        if (xml == null || Text.trim(xml).isEmpty()) return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<jsplugins>\n  " + entry + "\n</jsplugins>\n";
        String out = OWN_PAIRED.matcher(OWN_SELF.matcher(xml).replaceAll("")).replaceAll("");
        if (!out.matches("(?s).*</jsplugins\\s*>.*")) throw new IOException(fileName + " is not a WPS add-in list (no </jsplugins>); it was left alone");
        out = out.replaceAll("(?m)^[ \\t]*\\r?\\n", "");
        return out.replaceFirst("(?s)</jsplugins\\s*>", "  " + entry + "\n</jsplugins>");
    }

    /**
     * The reference for ZOTERO_PREF_1, ZOTERO_PREF_2, … (what the add-in does, as Word does): pieces of
     * at most 255 UTF-16 code units; when the 255th unit would be a high surrogate the piece ends one
     * earlier, so a surrogate pair is never split.
     */
    public static List<String> propertyChunks(String value) {
        List<String> out = new ArrayList<>();
        for (int at = 0; at < value.length(); ) {
            int end = Math.min(value.length(), at + 255);
            if (end < value.length() && Character.isHighSurrogate(value.charAt(end - 1))) end--;
            out.add(value.substring(at, end));
            at = end;
        }
        return out;
    }
}
