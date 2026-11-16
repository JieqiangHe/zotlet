package zotlet;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/** The version stamped from package.json when the jar is built. */
public final class Version {
    private Version() {}

    private static final String VALUE = read();

    public static String current() { return VALUE; }

    private static String read() {
        try (InputStream in = Version.class.getResourceAsStream("version")) {
            if (in != null) {
                String v = new String(in.readAllBytes(), StandardCharsets.UTF_8).trim();
                if (!v.isEmpty()) return v;
            }
        } catch (Exception e) { /* fall through */ }
        return "dev";
    }
}
