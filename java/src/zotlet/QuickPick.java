package zotlet;

import java.awt.BorderLayout;
import java.awt.Color;
import java.awt.Component;
import java.awt.Cursor;
import java.awt.Desktop;
import java.awt.Dimension;
import java.awt.EventQueue;
import java.awt.FlowLayout;
import java.awt.Font;
import java.awt.FontMetrics;
import java.awt.Graphics;
import java.awt.Graphics2D;
import java.awt.GraphicsDevice;
import java.awt.GraphicsEnvironment;
import java.awt.KeyEventDispatcher;
import java.awt.KeyboardFocusManager;
import java.awt.MouseInfo;
import java.awt.Point;
import java.awt.Rectangle;
import java.awt.RenderingHints;
import java.awt.Shape;
import java.awt.Toolkit;
import java.awt.BasicStroke;
import java.awt.event.InputEvent;
import java.awt.event.KeyAdapter;
import java.awt.event.KeyEvent;
import java.awt.event.MouseAdapter;
import java.awt.event.MouseEvent;
import java.awt.event.WindowAdapter;
import java.awt.event.WindowEvent;
import java.awt.geom.Path2D;
import java.awt.geom.RoundRectangle2D;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import javax.swing.BorderFactory;
import javax.swing.Box;
import javax.swing.BoxLayout;
import javax.swing.DefaultListModel;
import javax.swing.JButton;
import javax.swing.JComponent;
import javax.swing.JDialog;
import javax.swing.JLabel;
import javax.swing.JList;
import javax.swing.JMenuItem;
import javax.swing.JPanel;
import javax.swing.JPopupMenu;
import javax.swing.JScrollBar;
import javax.swing.JScrollPane;
import javax.swing.JTextField;
import javax.swing.KeyStroke;
import javax.swing.ListCellRenderer;
import javax.swing.ListSelectionModel;
import javax.swing.SwingUtilities;
import javax.swing.Timer;
import javax.swing.text.JTextComponent;
import javax.swing.event.DocumentEvent;
import javax.swing.event.DocumentListener;
import javax.swing.plaf.basic.BasicScrollBarUI;

import static zotlet.Json.list;
import static zotlet.Json.map;
import static zotlet.Json.obj;

/**
 * The citation / style pop-up drawn by Java itself (Swing), for Windows and Linux and as the
 * second choice on macOS: a launcher-style card over the word processor (rounded, a large search
 * line, a result list, a bar with the keys; light or dark like the system).
 *
 * Keys: type to search · ↑↓ move · click to add or remove · Enter inserts the chosen
 * references (the highlighted row if none are chosen yet) · double-click inserts ·
 * ⌫ on an empty search removes the last reference · Esc cancels.
 */
public final class QuickPick {
    private QuickPick() {}

    /** What the window shows and what the keys do; no AWT here, so it can be checked anywhere. */
    public static final class Model {
        public final boolean cite;
        final Map<String, Object> spec;
        private final List<Map<String, Object>> all = new ArrayList<>();
        public List<Map<String, Object>> rows = new ArrayList<>();
        public final List<String> chosen = new ArrayList<>();
        /** locator / label / prefix / suffix for each chosen id. */
        public final Map<String, Map<String, String>> extras = new LinkedHashMap<>();
        /** The chip whose page / prefix / suffix fields are being edited. */
        public String active;
        public int cursor = -1;
        /** "" is the whole library. Otherwise the topic whose references (and its sub-topics') are listed. */
        public String scope = "";
        private String query = "";
        private final Map<String, String> topicNames = new LinkedHashMap<>();
        private final Map<String, String> topicParents = new LinkedHashMap<>();
        private final Map<String, Set<String>> topicItems = new LinkedHashMap<>();
        /** Menu order: "" (all references), then topics depth-first. */
        public final List<String> scopeIds = new ArrayList<>();
        public final List<String> scopeLabels = new ArrayList<>();

        public Model(Map<String, Object> spec) {
            this.spec = spec;
            cite = !"style".equals(spec.get("mode"));
            List<Object> source = list(spec.get(cite ? "items" : "styles"));
            if (source != null) for (Object o : source) all.add(map(o));
            if (cite) loadTopics();
            if (cite && list(spec.get("selected")) != null) {
                for (Object id : list(spec.get("selected"))) if (byId(Json.jsString(id)) != null && !chosen.contains(Json.jsString(id))) chosen.add(Json.jsString(id));
            }
            if (cite) {
                for (String id : chosen) ensureExtra(id);
                if (!chosen.isEmpty()) active = chosen.get(chosen.size() - 1);
            }
            filter("");
            if (!cite) for (int i = 0; i < rows.size(); i++) if (rows.get(i).get("id").equals(spec.get("style"))) cursor = i;
        }

        private void loadTopics() {
            List<Object> topics = list(spec.get("topics"));
            if (topics == null) return;
            for (Object o : topics) {
                Map<String, Object> t = map(o);
                if (t == null || !(t.get("id") instanceof String) || ((String) t.get("id")).isEmpty()) continue;
                String id = (String) t.get("id");
                topicNames.put(id, t.get("name") instanceof String && !((String) t.get("name")).isEmpty() ? (String) t.get("name") : "Topic");
                topicParents.put(id, t.get("parent") instanceof String ? (String) t.get("parent") : "");
                Set<String> ids = new LinkedHashSet<>();
                if (list(t.get("itemIds")) != null) for (Object item : list(t.get("itemIds"))) if (item instanceof String) ids.add((String) item);
                topicItems.put(id, ids);
            }
            scopeIds.add("");
            scopeLabels.add("All references");
            addTopicMenu("", 0);
            String wanted = spec.get("topic") instanceof String ? (String) spec.get("topic") : "";
            if (topicNames.containsKey(wanted)) scope = wanted;
        }

        private void addTopicMenu(String parent, int depth) {
            for (String id : topicNames.keySet()) {
                if (!parent.equals(topicParents.get(id))) continue;
                scopeIds.add(id);
                scopeLabels.add("  ".repeat(depth) + topicNames.get(id));
                addTopicMenu(id, depth + 1);
            }
        }

        public boolean hasTopics() { return topicNames.size() > 0; }

        /** The name shown on the scope control. */
        public String scopeLabel() { return scope.isEmpty() ? "All references" : topicNames.getOrDefault(scope, "Topic"); }

        /** Switch the list to one topic (including its sub-topics) or "" for the whole library. */
        public void setScope(String id) {
            scope = id != null && topicNames.containsKey(id) ? id : "";
            filter(query);
        }

        private Set<String> rollup(String id) {
            Set<String> items = new LinkedHashSet<>();
            ArrayDeque<String> stack = new ArrayDeque<>();
            Set<String> seen = new HashSet<>();
            stack.add(id);
            while (!stack.isEmpty()) {
                String cur = stack.removeFirst();
                if (!seen.add(cur)) continue;
                Set<String> ids = topicItems.get(cur);
                if (ids != null) items.addAll(ids);
                for (Map.Entry<String, String> e : topicParents.entrySet()) if (cur.equals(e.getValue())) stack.add(e.getKey());
            }
            return items;
        }

        public String emptyText() {
            if (!cite) return "No styles match";
            if (Text.trim(query).isEmpty() && !scope.isEmpty()) return "Nothing in this topic";
            return "No references match";
        }

        void ensureExtra(String id) {
            if (id == null || extras.containsKey(id)) return;
            Map<String, String> m = new LinkedHashMap<>();
            m.put("label", "page");
            m.put("locator", "");
            m.put("prefix", "");
            m.put("suffix", "");
            List<Object> selectedItems = list(spec.get("selectedItems"));
            if (selectedItems != null) for (Object o : selectedItems) {
                Map<String, Object> it = map(o);
                if (!id.equals(Json.jsString(it.get("id")))) continue;
                for (String k : Picker.CITATION_FIELDS) {
                    if (it.get(k) instanceof String) m.put(k, (String) it.get(k));
                }
                if (m.get("label") == null || m.get("label").isEmpty()) m.put("label", "page");
            }
            extras.put(id, m);
        }

        public void selectChip(String id) {
            if (chosen.contains(id)) active = id;
        }

        /** True when a chosen reference already has a page, prefix or suffix (its locator fields open at once). */
        public boolean hasLocator() {
            for (String id : chosen) {
                Map<String, String> extra = extras.get(id);
                if (extra == null) continue;
                for (String k : new String[]{"locator", "prefix", "suffix"}) {
                    String v = extra.get(k);
                    if (v != null && !Text.trim(v).isEmpty()) return true;
                }
            }
            return false;
        }

        public void setExtra(String key, String value) {
            if (active == null) return;
            ensureExtra(active);
            extras.get(active).put(key, value == null ? "" : value);
        }

        public String extra(String key) {
            Map<String, String> m = active == null ? null : extras.get(active);
            if (m == null || m.get(key) == null) return "";
            return m.get(key);
        }

        private Map<String, Object> byId(String id) {
            for (Map<String, Object> i : all) if (id.equals(i.get("id"))) return i;
            return null;
        }

        /** Rows in the current topic that contain every word of the query; the first one is highlighted. */
        public void filter(String query) {
            this.query = query == null ? "" : query;
            List<String> words = new ArrayList<>();
            for (String w : Text.lower(this.query).split("[\\s\\u3000]+")) if (!w.isEmpty()) words.add(w);
            Set<String> allow = !cite || scope.isEmpty() ? null : rollup(scope);
            rows = new ArrayList<>();
            for (Map<String, Object> r : all) {
                if (allow != null && !allow.contains(Json.jsString(r.get("id")))) continue;
                String hay = cite ? Json.jsString(r.get("search")) : Text.lower(Json.jsString(r.get("label")) + " " + Json.jsString(r.get("id")));
                boolean ok = true;
                for (String w : words) if (!hay.contains(w)) { ok = false; break; }
                if (ok) rows.add(r);
            }
            cursor = rows.isEmpty() ? -1 : 0;
        }

        public void move(int by) {
            if (!rows.isEmpty()) cursor = Math.max(0, Math.min(rows.size() - 1, cursor + by));
        }

        public Map<String, Object> highlighted() {
            return cursor >= 0 && cursor < rows.size() ? rows.get(cursor) : null;
        }

        public boolean isChosen(Map<String, Object> row) {
            return cite && chosen.contains(row.get("id"));
        }

        /** Add the highlighted reference to the citation. */
        public void add() {
            Map<String, Object> h = highlighted();
            if (h != null && !chosen.contains(h.get("id"))) {
                String id = (String) h.get("id");
                chosen.add(id);
                ensureExtra(id);
                active = id;
            }
        }

        /** A click on a row: put that reference into the citation, or take it out again. */
        public void toggle(int row) {
            if (row < 0 || row >= rows.size()) return;
            cursor = row;
            if (!cite) return;
            String id = (String) rows.get(row).get("id");
            if (!chosen.remove(id)) {
                chosen.add(id);
                ensureExtra(id);
                active = id;
            } else {
                extras.remove(id);
                if (id.equals(active)) active = chosen.isEmpty() ? null : chosen.get(chosen.size() - 1);
            }
        }

        public boolean removeLast() {
            if (!cite || chosen.isEmpty()) return false;
            remove(chosen.get(chosen.size() - 1));
            return true;
        }

        /** Enter always inserts: the chosen references, or the highlighted row if none are chosen yet. */
        public String enter(String query, boolean modifier) {
            return "finish";
        }

        /** The line under the search field. */
        public String status() {
            if (!cite) return "Type to search · ↑↓ choose · Enter sets the style · Esc cancels";
            if (chosen.isEmpty()) return "Type to search · click to add · Enter inserts the highlighted row · Esc cancels";
            List<String> names = new ArrayList<>();
            for (String id : chosen) { Map<String, Object> i = byId(id); names.add(i == null ? id : Json.jsString(i.get("short"))); }
            return "Citing: " + String.join("; ", names) + "   —   Enter inserts · ⌫ removes the last";
        }

        /** The short note at the left of the bottom bar. */
        public String note() {
            if (!cite) return rows.size() + (rows.size() == 1 ? " style" : " styles");
            if (chosen.isEmpty()) return rows.size() + (rows.size() == 1 ? " reference" : " references") + " · click to choose";
            return chosen.size() + " chosen · click adds more";
        }

        /** The label of a chosen reference (for its chip). */
        public String label(String id) {
            Map<String, Object> i = byId(id);
            return i == null ? id : Json.jsString(i.get("short"));
        }

        public void remove(String id) {
            chosen.remove(id);
            extras.remove(id);
            if (id.equals(active)) active = chosen.isEmpty() ? null : chosen.get(chosen.size() - 1);
        }

        /** The answer (the shape Picker.parseResult checks), or null when there is nothing to answer yet. */
        public Map<String, Object> result(String styleId, Boolean bookmarks) {
            if (!cite) {
                Map<String, Object> h = highlighted();
                if (h == null) return null;
                Map<String, Object> out = obj("style", h.get("id"));
                if (bookmarks != null) out.put("bookmarks", bookmarks);
                return out;
            }
            if (chosen.isEmpty()) add();
            if (chosen.isEmpty()) return null;
            Map<String, Object> out = obj("ids", new ArrayList<Object>(chosen));
            if (styleId != null) out.put("style", styleId);
            List<Object> citationItems = new ArrayList<>();
            for (String id : chosen) {
                Map<String, Object> item = obj("id", id);
                Map<String, String> extra = extras.get(id);
                if (extra != null) for (String k : Picker.CITATION_FIELDS) {
                    String v = extra.get(k);
                    if (v != null && !Text.trim(v).isEmpty()) item.put(k, v);
                }
                // "page" is the default label in the form; do not send it without a locator.
                if (!item.containsKey("locator")) item.remove("label");
                citationItems.add(item);
            }
            out.put("citationItems", citationItems);
            return out;
        }
    }

    /** A window can be shown here (there is a screen). */
    public static boolean available() {
        try { return !GraphicsEnvironment.isHeadless(); } catch (Throwable e) { return false; }
    }

    private static final long TIMEOUT_MINUTES = 30;
    static final String TITLE = "zotlet citation";

    // ---------- look ----------

    /** The page's palette (public/style.css), light and dark. */
    static final class Theme {
        final boolean dark;
        final Color card, bar, line, text, soft, muted, accent, accentHover, onAccent, ink, row, key, chip, under;

        Theme(boolean dark) {
            this.dark = dark;
            card = new Color(dark ? 0x262624 : 0xfcfbf8);
            bar = new Color(dark ? 0x2b2a28 : 0xf7f5f0);
            line = new Color(dark ? 0x3a3936 : 0xe6e2d8);
            text = new Color(dark ? 0xecebe6 : 0x1f1e1c);
            soft = new Color(dark ? 0xc3c1b8 : 0x57554f);
            muted = new Color(dark ? 0x8f8d85 : 0x78756c);
            // The page's accent (svguest's blue): --accent, --accent-hover, --accent-ink, --chip-bg.
            accent = new Color(dark ? 0x4c8df6 : 0x1a73e8);
            accentHover = new Color(dark ? 0x619bf7 : 0x1765cc);
            onAccent = new Color(dark ? 0x1f1e1d : 0xffffff);
            ink = new Color(dark ? 0x8bb8ff : 0x1453b0);
            row = new Color(dark ? 0x32312e : 0xefece4);
            key = new Color(dark ? 0x3a3936 : 0xe9e5db);
            chip = new Color(dark ? 0x2a3a55 : 0xe8f0fe);
            under = new Color(dark ? 0x4b4944 : 0xd6d1c3);
        }
    }

    /** Dark like the system? ZOTLET_PICKER_THEME=dark|light decides; else the system setting is read. */
    static boolean systemDark() {
        String forced = System.getenv("ZOTLET_PICKER_THEME");
        if ("dark".equals(forced)) return true;
        if ("light".equals(forced)) return false;
        try {
            if (Picker.MAC) return Proc.run(Arrays.asList("/usr/bin/defaults", "read", "-g", "AppleInterfaceStyle"), 1500).toLowerCase(java.util.Locale.ROOT).contains("dark");
            if (Picker.WINDOWS) {
                return Proc.run(Arrays.asList("reg", "query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", "/v", "AppsUseLightTheme"), 1500).contains("0x0");
            }
            return Proc.run(Arrays.asList("gsettings", "get", "org.gnome.desktop.interface", "color-scheme"), 1500).contains("dark");
        } catch (Exception e) {
            return false; // light: the key is absent (macOS in light mode) or the tool is not there
        }
    }

    private static String family;

    /** A screen font that has Latin and Chinese glyphs: PingFang (macOS), Microsoft YaHei UI (Windows), else Java's Sans Serif. */
    private static synchronized String family() {
        if (family == null) {
            family = Font.SANS_SERIF;
            String wanted = Picker.MAC ? "PingFang SC" : Picker.WINDOWS ? "Microsoft YaHei UI" : null;
            try {
                if (wanted != null && Arrays.asList(GraphicsEnvironment.getLocalGraphicsEnvironment().getAvailableFontFamilyNames()).contains(wanted)) family = wanted;
            } catch (RuntimeException e) { /* keep Sans Serif */ }
        }
        return family;
    }

    static Font font(float size, boolean bold) {
        return new Font(family(), bold ? Font.BOLD : Font.PLAIN, 1).deriveFont(size);
    }

    /** `font`, or Java's Sans Serif (which falls back between fonts) when it lacks a character of `text`. */
    static Font fit(Font font, String text) {
        return font.canDisplayUpTo(text) < 0 ? font : new Font(Font.SANS_SERIF, font.getStyle(), 1).deriveFont(font.getSize2D());
    }

    static Graphics2D smooth(Graphics g) {
        Graphics2D g2 = (Graphics2D) g;
        g2.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        g2.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
        g2.setRenderingHint(RenderingHints.KEY_STROKE_CONTROL, RenderingHints.VALUE_STROKE_PURE);
        return g2;
    }

    /** `text` cut with an ellipsis to fit `width`. */
    static String clip(String text, FontMetrics fm, int width) {
        if (width <= 0) return "";
        if (fm.stringWidth(text) <= width) return text;
        int n = text.length();
        while (n > 0 && fm.stringWidth(text.substring(0, n) + "…") > width) n--;
        return n == 0 ? "" : text.substring(0, n).trim() + "…";
    }

    static void drawText(Graphics2D g, String text, Font font, Color color, int x, int baseline) {
        g.setFont(fit(font, text));
        g.setColor(color);
        g.drawString(text, x, baseline);
    }

    /** Windows that are open now (tests look here). */
    public static final List<Window> OPEN = new java.util.concurrent.CopyOnWriteArrayList<>();

    private static volatile Boolean dark;

    /** Light or dark, as last seen (asking the system takes a moment); asked again in the background. */
    static boolean dark() {
        Boolean known = dark;
        if (known == null) known = dark = systemDark();
        else Proc.POOL.submit(() -> { dark = systemDark(); });
        return known;
    }

    /** Do the slow first steps (the font list, the system's colours, Swing itself) before the first citation. */
    public static void warm() {
        if (!available()) return;
        Thread t = new Thread(() -> {
            try {
                dark = systemDark();
                family();
                EventQueue.invokeLater(() -> new javax.swing.JTextField().getPreferredSize());
            } catch (Throwable e) { /* the first pop-up does it */ }
        }, "zotlet-pick-warm");
        t.setDaemon(true);
        t.start();
    }

    /** Show the pop-up and wait. The answer, or null if cancelled; throws if no window can be shown. */
    public static Map<String, Object> show(Map<String, Object> nativeSpec) throws Exception {
        if (!available()) throw new IllegalStateException("no screen");
        Theme theme = new Theme(dark());
        CompletableFuture<Map<String, Object>> answer = new CompletableFuture<>();
        Window[] window = new Window[1];
        EventQueue.invokeLater(() -> {
            try { window[0] = new Window(new Model(nativeSpec), answer, theme); window[0].open(); }
            catch (Throwable e) { answer.completeExceptionally(e); }
        });
        try {
            return answer.get(TIMEOUT_MINUTES, TimeUnit.MINUTES);
        } catch (TimeoutException e) {
            return null;
        } catch (java.util.concurrent.ExecutionException e) {
            throw new RuntimeException(String.valueOf(e.getCause() == null ? e : e.getCause()));
        } finally {
            EventQueue.invokeLater(() -> { if (window[0] != null) window[0].close(); });
        }
    }

    // ---------- the window ----------

    /** The Swing window around a Model. Everything here runs on the event thread. */
    public static final class Window {
        static final int WIDTH = 600, HEIGHT = 412, RADIUS = 12, ROW = 32;

        public final Model model;
        final CompletableFuture<Map<String, Object>> answer;
        final Theme t;
        public final JDialog dialog = new JDialog((java.awt.Frame) null, TITLE);
        public final JTextField field;
        final DefaultListModel<Map<String, Object>> listModel = new DefaultListModel<>();
        final JList<Map<String, Object>> list;
        final List<String> styleIds = new ArrayList<>(), styleLabels = new ArrayList<>();
        int style = -1;
        boolean bookmarks, hasBookmarks, bookmarksLocked;
        /** Transparent corners around the rounded card (needs a translucent window). No painted shadow:
         *  on macOS it showed as a grey see-through frame around the card. */
        final boolean glass;
        final int pad;
        JComponent head, chips, foot, note;
        LocatorBar locator;
        InsertPill insertPill;
        MorePill morePill;
        JPanel locatorRow;
        JLabel hint;
        Hint primary, second;
        KeyEventDispatcher stealKeys;
        String locatorShown;
        /** The page / prefix / suffix fields are closed until “…” is clicked (or a citation with values is edited). */
        boolean locatorOpen;

        Window(Model model, CompletableFuture<Map<String, Object>> answer, Theme theme) {
            this.model = model;
            this.answer = answer;
            this.t = theme;
            boolean translucent = false;
            try {
                translucent = GraphicsEnvironment.getLocalGraphicsEnvironment().getDefaultScreenDevice()
                    .isWindowTranslucencySupported(GraphicsDevice.WindowTranslucency.PERPIXEL_TRANSLUCENT);
            } catch (RuntimeException e) { /* a plain window */ }
            glass = translucent;
            pad = 0;
            field = new Search();
            list = new Rows();
            locatorOpen = model.cite && model.hasLocator();
            build();
        }

        private void build() {
            dialog.setUndecorated(true);
            dialog.setAlwaysOnTop(true);
            dialog.setDefaultCloseOperation(JDialog.DISPOSE_ON_CLOSE);
            try { dialog.setType(java.awt.Window.Type.UTILITY); } catch (RuntimeException e) { /* not on this platform */ }

            JPanel card = new Card();
            card.setLayout(new BorderLayout());
            card.setBorder(BorderFactory.createEmptyBorder(pad + 1, pad + 1, pad + 1, pad + 1));

            // Head: the search line (+ the style of a new document), then the references chosen so far.
            field.setFont(font(16, false));
            field.setForeground(t.text);
            field.setCaretColor(t.accent);
            field.setSelectionColor(t.chip);
            field.setSelectedTextColor(t.text);
            field.setOpaque(false);
            field.setBorder(BorderFactory.createEmptyBorder(4, 0, 4, 0));
            JPanel line = new JPanel(new BorderLayout(10, 0));
            line.setOpaque(false);
            line.setBorder(BorderFactory.createEmptyBorder(9, 16, 7, 10));
            line.add(field, BorderLayout.CENTER);
            if (model.cite && model.hasTopics()) line.add(new ScopePill(), BorderLayout.WEST);
            List<Object> styles = list(model.spec.get("styles"));
            if (model.cite && Json.truthy(model.spec.get("askStyle")) && styles != null && !styles.isEmpty()) {
                for (Object o : styles) {
                    Map<String, Object> s = map(o);
                    styleIds.add(Json.jsString(s.get("id")));
                    styleLabels.add(Json.jsString(s.get("label")));
                    if (s.get("id").equals(model.spec.get("style"))) style = styleIds.size() - 1;
                }
                if (style < 0) style = 0;
                line.add(new StylePill(), BorderLayout.EAST);
            }
            chips = new Chips();
            JPanel headPanel = new JPanel(new BorderLayout());
            headPanel.setOpaque(false);
            headPanel.add(line, BorderLayout.NORTH);
            if (model.cite) {
                locator = new LocatorBar();
                insertPill = new InsertPill();
                morePill = new MorePill();
                JPanel chipsRow = new JPanel(new BorderLayout());
                chipsRow.setOpaque(false);
                chipsRow.setBorder(BorderFactory.createEmptyBorder(0, 0, 0, 12));
                chipsRow.add(chips, BorderLayout.CENTER);
                JPanel detail = new JPanel();
                detail.setLayout(new BoxLayout(detail, BoxLayout.X_AXIS));
                detail.setOpaque(false);
                detail.setBorder(BorderFactory.createEmptyBorder(2, 0, 4, 12));
                detail.add(Box.createHorizontalStrut(16));
                hint = new JLabel("Choose references below");
                hint.setFont(font(12, false));
                hint.setForeground(t.muted);
                hint.setBorder(BorderFactory.createEmptyBorder(0, 0, 0, 10));
                detail.add(hint);
                // The page / prefix / suffix fields stay out of the way: this row is just “…” and Insert.
                detail.add(morePill);
                detail.add(Box.createHorizontalGlue());
                detail.add(insertPill);
                locatorRow = new JPanel(new BorderLayout());
                locatorRow.setOpaque(false);
                locatorRow.setBorder(BorderFactory.createEmptyBorder(0, 16, 6, 12));
                locatorRow.add(locator, BorderLayout.WEST);
                locatorRow.setVisible(false);
                JPanel below = new JPanel(new BorderLayout());
                below.setOpaque(false);
                below.add(chipsRow, BorderLayout.NORTH);
                below.add(detail, BorderLayout.CENTER);
                below.add(locatorRow, BorderLayout.SOUTH);
                headPanel.add(below, BorderLayout.SOUTH);
            }
            head = headPanel;
            card.add(head, BorderLayout.NORTH);

            // Results.
            list.setSelectionMode(ListSelectionModel.SINGLE_SELECTION);
            list.setFocusable(false); // typing always goes to the search field
            list.setFixedCellHeight(ROW);
            list.setOpaque(false);
            list.setCellRenderer(new RowView());
            list.addMouseListener(new MouseAdapter() {
                @Override public void mousePressed(MouseEvent e) {
                    int row = list.locationToIndex(e.getPoint());
                    if (row < 0 || list.getCellBounds(row, row) == null || !list.getCellBounds(row, row).contains(e.getPoint())) return;
                    // mousePressed so the first click selects even when it also focuses the window
                    // (mouseClicked is often swallowed in that case). A double-press inserts.
                    if (e.getClickCount() >= 2) { model.cursor = row; if (model.cite) model.add(); finish(true); }
                    else { model.toggle(row); render(); }
                }
            });
            JScrollPane scroll = new JScrollPane(list);
            scroll.setOpaque(false);
            scroll.getViewport().setOpaque(false);
            scroll.setBorder(BorderFactory.createEmptyBorder(4, 6, 4, 2));
            scroll.setHorizontalScrollBarPolicy(JScrollPane.HORIZONTAL_SCROLLBAR_NEVER);
            JScrollBar bar = scroll.getVerticalScrollBar();
            bar.setUI(new ThinBar());
            bar.setOpaque(false);
            bar.setPreferredSize(new Dimension(10, 0));
            bar.setUnitIncrement(ROW);
            card.add(scroll, BorderLayout.CENTER);

            // Bottom bar: a note (or the bookmarks choice) on the left, Cancel and Insert buttons on the right.
            JPanel bottom = new JPanel(new BorderLayout());
            bottom.setOpaque(false);
            bottom.setBorder(BorderFactory.createEmptyBorder(0, 16, 0, 10));
            bottom.setPreferredSize(new Dimension(10, 44));
            if (!model.cite && model.spec.get("bookmarks") instanceof Boolean) {
                hasBookmarks = true;
                bookmarks = (Boolean) model.spec.get("bookmarks");
                bookmarksLocked = Json.truthy(model.spec.get("bookmarksLocked"));
                note = new Check("Also open in Microsoft Word with Zotero (bookmarks)");
            } else {
                note = new Note();
            }
            bottom.add(note, BorderLayout.CENTER);
            second = new Hint("Insert now", new String[0], false, () -> finish(true)); // (⌘/Ctrl Enter; not shown)
            primary = new Hint("", new String[0], true, () -> key(KeyEvent.VK_ENTER, false));
            JPanel buttons = new JPanel(new java.awt.FlowLayout(java.awt.FlowLayout.RIGHT, 8, 9));
            buttons.setOpaque(false);
            buttons.add(new Hint("Cancel", new String[0], false, () -> finish(false)));
            buttons.add(primary);
            bottom.add(buttons, BorderLayout.EAST);
            // Citations have no bottom bar (the user found it ugly): Insert sits at the end of the chips row.
            if (!model.cite) {
                foot = bottom;
                card.add(foot, BorderLayout.SOUTH);
            }

            field.getDocument().addDocumentListener(new DocumentListener() {
                void changed() { model.filter(field.getText()); render(); }
                @Override public void insertUpdate(DocumentEvent e) { changed(); }
                @Override public void removeUpdate(DocumentEvent e) { changed(); }
                @Override public void changedUpdate(DocumentEvent e) { changed(); }
            });
            field.addKeyListener(new KeyAdapter() {
                @Override public void keyPressed(KeyEvent e) { if (key(e.getKeyCode(), (e.getModifiersEx() & (InputEvent.CTRL_DOWN_MASK | InputEvent.META_DOWN_MASK)) != 0)) e.consume(); }
            });
            // Esc works wherever the focus is.
            card.registerKeyboardAction(e -> finish(false), KeyStroke.getKeyStroke(KeyEvent.VK_ESCAPE, 0), JComponent.WHEN_IN_FOCUSED_WINDOW);

            // The window has no title bar: drag it by its background.
            MouseAdapter drag = new MouseAdapter() {
                Point from;
                @Override public void mousePressed(MouseEvent e) { from = e.getPoint(); }
                @Override public void mouseDragged(MouseEvent e) {
                    Point at = e.getLocationOnScreen();
                    if (from != null) dialog.setLocation(at.x - from.x, at.y - from.y);
                }
            };
            card.addMouseListener(drag);
            card.addMouseMotionListener(drag);

            dialog.setAutoRequestFocus(true);
            dialog.setFocusableWindowState(true);
            dialog.addWindowListener(new WindowAdapter() {
                @Override public void windowOpened(WindowEvent e) { focusSearch(); }
                @Override public void windowActivated(WindowEvent e) { focusSearch(); }
                @Override public void windowClosed(WindowEvent e) { dropKeyDispatcher(); OPEN.remove(Window.this); answer.complete(null); }
            });
            dialog.setContentPane(card);
            dialog.setSize(WIDTH + 2 * pad, HEIGHT + 2 * pad);
            if (glass) {
                try { dialog.setBackground(new Color(0, 0, 0, 0)); } catch (RuntimeException e) { /* square corners */ }
                dialog.getRootPane().putClientProperty("Window.shadow", Boolean.TRUE); // macOS: its own thin shadow, along the card
            } else {
                // No translucency (e.g. Linux without a compositor): cut the corners instead.
                try { dialog.setShape(new RoundRectangle2D.Float(0, 0, WIDTH, HEIGHT, RADIUS * 2, RADIUS * 2)); } catch (RuntimeException e) { /* square corners */ }
                dialog.addComponentListener(new java.awt.event.ComponentAdapter() {
                    @Override public void componentResized(java.awt.event.ComponentEvent e) {
                        try { dialog.setShape(new RoundRectangle2D.Float(0, 0, dialog.getWidth(), dialog.getHeight(), RADIUS * 2, RADIUS * 2)); } catch (RuntimeException x) { /* square corners */ }
                    }
                });
            }
            render();
        }

        /** A key pressed in the search field; true when it was used. */
        public boolean key(int code, boolean modifier) {
            switch (code) {
                case KeyEvent.VK_ESCAPE: finish(false); return true;
                case KeyEvent.VK_DOWN: model.move(1); render(); return true;
                case KeyEvent.VK_UP: model.move(-1); render(); return true;
                case KeyEvent.VK_PAGE_DOWN: model.move(8); render(); return true;
                case KeyEvent.VK_PAGE_UP: model.move(-8); render(); return true;
                case KeyEvent.VK_ENTER:
                    model.enter(field.getText(), modifier);
                    finish(true);
                    return true;
                case KeyEvent.VK_BACK_SPACE:
                    if (field.getText().isEmpty() && model.removeLast()) { render(); return true; }
                    return false;
                default: return false;
            }
        }

        void render() {
            if (listModel.size() != model.rows.size() || !Arrays.asList(listModel.toArray()).equals(model.rows)) {
                listModel.clear();
                for (Map<String, Object> r : model.rows) listModel.addElement(r);
            }
            if (model.cursor >= 0) { list.setSelectedIndex(model.cursor); list.ensureIndexIsVisible(model.cursor); }
            else list.clearSelection();
            primary.label = !model.cite ? "Use style" : "Insert";
            primary.setVisible(model.highlighted() != null || (model.cite && !model.chosen.isEmpty()));
            second.setVisible(false);
            boolean chosen = !model.chosen.isEmpty();
            if (insertPill != null) insertPill.setVisible(model.highlighted() != null || chosen);
            if (morePill != null) { morePill.setVisible(chosen); morePill.setOpen(locatorOpen); }
            if (hint != null) hint.setVisible(!chosen);
            boolean showLocator = chosen && locatorOpen;
            if (locator != null) {
                locator.setVisible(showLocator);
                String sig = String.valueOf(model.active) + "/" + model.chosen;
                if (showLocator && !sig.equals(locatorShown)) { locatorShown = sig; locator.load(); }
                locator.revalidate();
                locator.repaint();
            }
            if (locatorRow != null) { locatorRow.setVisible(showLocator); locatorRow.revalidate(); locatorRow.repaint(); }
            for (JComponent c : new JComponent[]{primary, second, note, chips, hint, insertPill, morePill, locatorRow}) { if (c != null) { c.revalidate(); c.repaint(); } }
            dialog.getContentPane().repaint();
        }

        /** The “…” button next to Insert: show or hide the page / prefix / suffix row. */
        public void toggleLocator() {
            if (model.chosen.isEmpty()) return;
            locatorOpen = !locatorOpen;
            render();
            if (locatorOpen) { locator.load(); locator.page.requestFocusInWindow(); }
            else field.requestFocusInWindow();
        }

        /** Are the page / prefix / suffix fields showing? (For the window test.) */
        public boolean locatorShowing() { return locatorRow != null && locatorRow.isVisible(); }

        void finish(boolean ok) {
            if (ok) {
                Map<String, Object> result = model.result(style >= 0 ? styleIds.get(style) : null, hasBookmarks ? Boolean.valueOf(bookmarks) : null);
                if (result == null) return;
                answer.complete(result);
            } else {
                answer.complete(null);
            }
            close();
        }

        void open() {
            // Centered, in the upper part of the screen the pointer is on (where the word processor is).
            Rectangle screen;
            try { screen = MouseInfo.getPointerInfo().getDevice().getDefaultConfiguration().getBounds(); }
            catch (RuntimeException e) { screen = new Rectangle(Toolkit.getDefaultToolkit().getScreenSize()); }
            dialog.setLocation(screen.x + (screen.width - dialog.getWidth()) / 2, screen.y + Math.max(40, (int) (screen.height * 0.4) - dialog.getHeight() / 2));
            OPEN.add(this);
            stealKeys = e -> catchTyped(e);
            KeyboardFocusManager.getCurrentKeyboardFocusManager().addKeyEventDispatcher(stealKeys);
            dialog.setVisible(true);
            toFront();
            focusSearch();
            // Linux often delivers the first keys before requestFocusInWindow sticks; retry briefly.
            Timer retry = new Timer(80, ev -> { if (dialog.isShowing()) focusSearch(); });
            retry.setRepeats(true);
            retry.setInitialDelay(50);
            final int[] n = {0};
            retry.addActionListener(ev -> { if (++n[0] >= 8 || field.isFocusOwner() || !dialog.isShowing()) retry.stop(); });
            retry.start();
            String keys = System.getenv("ZOTLET_PICK_KEYS");
            if (keys != null && !keys.isEmpty()) play(keys.split(";"), 0);
            // Windows may refuse the keyboard to a program in the background: ask once more, through the shell.
            if (Picker.WINDOWS) {
                Timer timer = new Timer(350, e -> {
                    if (dialog.isShowing() && !dialog.isFocused()) {
                        Proc.spawn(Arrays.asList("powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command",
                            "(New-Object -ComObject WScript.Shell).AppActivate('" + TITLE + "')"));
                    }
                });
                timer.setRepeats(false);
                timer.start();
            }
        }

        /** Tests (ZOTLET_PICK_KEYS="type:apple;enter;enter"): press these keys in the window, one after another. */
        private void play(String[] steps, int at) {
            if (at >= steps.length || !dialog.isDisplayable()) return;
            Timer timer = new Timer(120, e -> {
                String step = steps[at].trim();
                if (step.startsWith("type:")) field.setText(step.substring(5));
                else if (step.equals("enter")) key(KeyEvent.VK_ENTER, false);
                else if (step.equals("down")) key(KeyEvent.VK_DOWN, false);
                else if (step.equals("up")) key(KeyEvent.VK_UP, false);
                else if (step.equals("backspace")) key(KeyEvent.VK_BACK_SPACE, false);
                else if (step.equals("esc")) key(KeyEvent.VK_ESCAPE, false);
                play(steps, at + 1);
            });
            timer.setRepeats(false);
            timer.start();
        }

        private void toFront() {
            try {
                Desktop d = Desktop.isDesktopSupported() ? Desktop.getDesktop() : null;
                if (d != null && d.isSupported(Desktop.Action.APP_REQUEST_FOREGROUND)) d.requestForeground(false);
            } catch (RuntimeException e) { /* best effort */ }
            dialog.toFront();
            dialog.requestFocus();
            focusSearch();
        }

        /** Focus the search field unless the user is already typing in a locator field. */
        void focusSearch() {
            Component f = KeyboardFocusManager.getCurrentKeyboardFocusManager().getFocusOwner();
            if (f instanceof JTextComponent && f != field && SwingUtilities.isDescendingFrom(f, dialog)) return;
            field.requestFocusInWindow();
        }

        /**
         * If the window is open but the search field does not have focus yet, typed characters
         * would otherwise be lost (the first keystroke after the pop-up appears, or after select-all).
         */
        boolean catchTyped(KeyEvent e) {
            if (!dialog.isShowing() || e.getID() != KeyEvent.KEY_TYPED) return false;
            char c = e.getKeyChar();
            if (c < 32 || c == 127) return false;
            Component f = KeyboardFocusManager.getCurrentKeyboardFocusManager().getFocusOwner();
            if (f instanceof JTextComponent) return false;
            if (f != null && !SwingUtilities.isDescendingFrom(f, dialog) && f != dialog) return false;
            field.requestFocusInWindow();
            try {
                field.getDocument().insertString(field.getCaretPosition(), String.valueOf(c), null);
            } catch (Exception ex) {
                field.setText(field.getText() + c);
                field.setCaretPosition(field.getText().length());
            }
            e.consume();
            return true;
        }

        void dropKeyDispatcher() {
            if (stealKeys != null) {
                KeyboardFocusManager.getCurrentKeyboardFocusManager().removeKeyEventDispatcher(stealKeys);
                stealKeys = null;
            }
        }

        void close() {
            dropKeyDispatcher();
            OPEN.remove(this);
            if (dialog.isDisplayable()) dialog.dispose();
        }

        // ---------- parts ----------

        /** The rounded card: shadow, background, the lines under the head and over the bottom bar. */
        private final class Card extends JPanel {
            Card() { setOpaque(false); }

            @Override protected void paintComponent(Graphics g0) {
                Graphics2D g = smooth(g0.create());
                int w = getWidth() - 2 * pad, h = getHeight() - 2 * pad;
                if (!glass) {
                    g.setColor(t.card);
                    g.fillRect(0, 0, getWidth(), getHeight());
                }
                Shape body = new RoundRectangle2D.Float(pad, pad, w, h, 2 * RADIUS, 2 * RADIUS);
                g.setColor(t.card);
                g.fill(body);
                Shape old = g.getClip();
                g.clip(body);
                if (foot != null) {
                    g.setColor(t.line);
                    g.fillRect(pad, foot.getY(), w, 1);
                }
                if (head != null) {
                    g.setColor(t.line);
                    g.fillRect(pad, head.getY() + head.getHeight(), w, 1);
                }
                g.setClip(old);
                g.setColor(t.dark ? new Color(0x4b4945) : new Color(0xd5d0c3));
                g.setStroke(new BasicStroke(1f));
                g.draw(new RoundRectangle2D.Float(pad + 0.5f, pad + 0.5f, w - 1, h - 1, 2 * RADIUS, 2 * RADIUS));
                g.dispose();
            }
        }

        /** The search line: no box, a placeholder while empty. */
        private final class Search extends JTextField {
            @Override protected void paintComponent(Graphics g) {
                smooth(g);
                super.paintComponent(g);
                if (!getText().isEmpty()) return;
                String hint = model.cite ? "Search references…" : "Search citation styles…";
                FontMetrics fm = g.getFontMetrics(getFont());
                drawText((Graphics2D) g, hint, getFont(), t.muted, getInsets().left + 2, (getHeight() - fm.getHeight()) / 2 + fm.getAscent());
            }
        }

        /** The list; says so when nothing matches. */
        private final class Rows extends JList<Map<String, Object>> {
            Rows() { super(listModel); }

            // Rows are as wide as the window: long titles are cut with an ellipsis, authors and year stay visible.
            @Override public boolean getScrollableTracksViewportWidth() { return true; }
            @Override public boolean getScrollableTracksViewportHeight() { return getModel().getSize() == 0; }

            @Override protected void paintComponent(Graphics g0) {
                super.paintComponent(g0);
                if (getModel().getSize() > 0) return;
                Graphics2D g = smooth(g0);
                String text = model.emptyText();
                Font f = font(14, false);
                FontMetrics fm = g.getFontMetrics(f);
                drawText(g, text, f, t.muted, (getWidth() - fm.stringWidth(text)) / 2, getHeight() / 2);
            }
        }

        /** One result: a mark (in the citation or not), the title, the journal, and authors + year on the right. */
        private final class RowView extends JComponent implements ListCellRenderer<Map<String, Object>> {
            Map<String, Object> row;
            boolean selected;

            @Override public Component getListCellRendererComponent(JList<? extends Map<String, Object>> l, Map<String, Object> value, int index, boolean isSelected, boolean focus) {
                row = value;
                selected = isSelected;
                return this;
            }

            @Override protected void paintComponent(Graphics g0) {
                Graphics2D g = smooth(g0.create());
                int w = getWidth(), h = getHeight();
                if (selected) {
                    g.setColor(t.row);
                    g.fill(new RoundRectangle2D.Float(0, 1, w - 4, h - 2, 12, 12));
                }
                boolean chosen = model.isChosen(row);
                int x = 10;
                if (model.cite) {
                    int cy = h / 2;
                    if (chosen) {
                        g.setColor(t.accent);
                        g.fillOval(x, cy - 8, 16, 16);
                        Path2D tick = new Path2D.Float();
                        tick.moveTo(x + 4.4, cy + 0.3); tick.lineTo(x + 7.1, cy + 3); tick.lineTo(x + 11.8, cy - 2.9);
                        g.setColor(t.onAccent);
                        g.setStroke(new BasicStroke(1.7f, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
                        g.draw(tick);
                    } else {
                        g.setColor(t.dark ? new Color(0x5a5853) : new Color(0xc9c4b6));
                        g.setStroke(new BasicStroke(1.3f));
                        g.drawOval(x + 1, cy - 7, 14, 14);
                    }
                    x += 26;
                }
                Font titleFont = font(13, false), small = font(12, false);
                String detail = model.cite ? Json.jsString(row.get("detail")) : "";
                String journal = model.cite && row.get("journal") != null ? Json.jsString(row.get("journal")) : "";
                String title = Json.jsString(row.get(model.cite ? "title" : "label"));
                FontMetrics tm = g.getFontMetrics(fit(titleFont, title)), sm = g.getFontMetrics(fit(small, detail + journal));
                int right = w - 14;
                int baseline = (h - tm.getHeight()) / 2 + tm.getAscent();
                if (!detail.isEmpty()) {
                    int dw = sm.stringWidth(detail);
                    drawText(g, detail, small, t.muted, right - dw, baseline);
                    right -= dw + 16;
                }
                int room = right - x;
                int journalRoom = journal.isEmpty() ? 0 : Math.min(sm.stringWidth(journal) + 12, room / 3);
                String shown = clip(title, tm, room - journalRoom);
                drawText(g, shown, titleFont, t.text, x, baseline);
                if (!journal.isEmpty()) {
                    int jx = x + tm.stringWidth(shown) + 12;
                    String j = clip(journal, sm, right - jx);
                    if (j.length() > 3) drawText(g, j, small, t.muted, jx, baseline);
                }
                g.dispose();
            }
        }

        /** The references chosen so far, as chips. Click selects one for page/prefix/suffix; × removes it. */
        private final class Chips extends JComponent {
            final List<Rectangle> boxes = new ArrayList<>();
            final List<Rectangle> closes = new ArrayList<>();
            final Font f = font(12, false);

            Chips() {
                setCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR));
                setToolTipText("Click a reference to edit its page, prefix or suffix; click × to remove it");
                addMouseListener(new MouseAdapter() {
                    @Override public void mousePressed(MouseEvent e) {
                        for (int i = 0; i < closes.size(); i++) {
                            if (closes.get(i).contains(e.getPoint()) && i < model.chosen.size()) { model.remove(model.chosen.get(i)); render(); return; }
                        }
                        for (int i = 0; i < boxes.size(); i++) {
                            if (boxes.get(i).contains(e.getPoint()) && i < model.chosen.size()) { model.selectChip(model.chosen.get(i)); render(); return; }
                        }
                    }
                });
            }

            @Override public Dimension getPreferredSize() { return new Dimension(10, 30); }
            @Override public Dimension getMinimumSize() { return getPreferredSize(); }

            @Override protected void paintComponent(Graphics g0) {
                Graphics2D g = smooth(g0.create());
                boxes.clear();
                closes.clear();
                int y = (getHeight() - 24) / 2;
                if (model.chosen.isEmpty()) {
                    g.dispose();
                    return;
                }
                int x = 16, limit = getWidth() - 10;
                for (int i = 0; i < model.chosen.size(); i++) {
                    String id = model.chosen.get(i);
                    String label = model.label(id);
                    FontMetrics fm = g.getFontMetrics(fit(f, label));
                    int rest = model.chosen.size() - i;
                    String more = "+" + rest;
                    int reserve = rest > 1 ? fm.stringWidth("+99") + 10 : 0;
                    int width = fm.stringWidth(label) + 36;
                    if (x + width > limit - reserve) {
                        drawText(g, more, f, t.muted, x + 2, y + (24 - fm.getHeight()) / 2 + fm.getAscent());
                        break;
                    }
                    Rectangle box = new Rectangle(x, y, width, 24);
                    boxes.add(box);
                    // A chip is a tag, not a button: only Insert carries the accent.
                    boolean on = id.equals(model.active);
                    g.setColor(on ? t.chip : t.row);
                    g.fill(new RoundRectangle2D.Float(box.x, box.y, box.width, box.height, 24, 24));
                    Color fg = on ? t.ink : t.soft;
                    drawText(g, label, f, fg, x + 10, box.y + (24 - fm.getHeight()) / 2 + fm.getAscent());
                    Rectangle close = new Rectangle(box.x + box.width - 18, box.y + 5, 14, 14);
                    closes.add(close);
                    g.setColor(fg);
                    g.setStroke(new BasicStroke(1.3f, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
                    int cx = close.x + 7, cy = close.y + 7;
                    g.drawLine(cx - 3, cy - 3, cx + 3, cy + 3);
                    g.drawLine(cx + 3, cy - 3, cx - 3, cy + 3);
                    x += width + 6;
                }
                g.dispose();
            }
        }

        /** The “…” button next to Insert: opens the page / prefix / suffix fields on demand. */
        private final class MorePill extends JComponent {
            boolean hover, open;

            MorePill() {
                setCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR));
                setToolTipText("Page, prefix and suffix (page number, text before / after the citation)");
                addMouseListener(new MouseAdapter() {
                    @Override public void mouseEntered(MouseEvent e) { hover = true; repaint(); }
                    @Override public void mouseExited(MouseEvent e) { hover = false; repaint(); }
                    @Override public void mousePressed(MouseEvent e) { toggleLocator(); }
                });
            }

            void setOpen(boolean value) { if (open != value) { open = value; repaint(); } }

            @Override public Dimension getPreferredSize() { return new Dimension(28, 24); }
            @Override public Dimension getMinimumSize() { return getPreferredSize(); }
            @Override public Dimension getMaximumSize() { return getPreferredSize(); }

            @Override protected void paintComponent(Graphics g0) {
                Graphics2D g = smooth(g0.create());
                int w = getWidth(), h = getHeight();
                Shape box = new RoundRectangle2D.Float(0.5f, 0.5f, w - 1, h - 1, 8, 8);
                g.setColor(open ? t.chip : hover ? t.row : t.card);
                g.fill(box);
                g.setColor(open ? t.accent : t.line.darker());
                g.setStroke(new BasicStroke(1f));
                g.draw(box);
                g.setColor(open ? t.ink : t.soft);
                for (int k = -1; k <= 1; k++) g.fillOval(w / 2 + k * 5 - 1, h / 2 - 1, 3, 3);
                g.dispose();
            }
        }

        /** Insert, at the right end of the editor line: the only accent-coloured control. */
        private final class InsertPill extends JComponent {
            final Font f = font(12, true);
            boolean hover;

            InsertPill() {
                setCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR));
                setToolTipText("Insert the citation");
                addMouseListener(new MouseAdapter() {
                    @Override public void mouseEntered(MouseEvent e) { hover = true; repaint(); }
                    @Override public void mouseExited(MouseEvent e) { hover = false; repaint(); }
                    @Override public void mousePressed(MouseEvent e) { finish(true); }
                });
            }

            @Override public Dimension getPreferredSize() {
                return new Dimension(getFontMetrics(f).stringWidth("Insert") + 26, 24);
            }

            @Override public Dimension getMaximumSize() { return getPreferredSize(); }

            @Override protected void paintComponent(Graphics g0) {
                Graphics2D g = smooth(g0.create());
                FontMetrics fm = g.getFontMetrics(f);
                g.setColor(hover ? t.accentHover : t.accent);
                g.fill(new RoundRectangle2D.Float(0, 0, getWidth(), getHeight(), 24, 24));
                drawText(g, "Insert", f, t.onAccent, (getWidth() - fm.stringWidth("Insert")) / 2, (getHeight() - fm.getHeight()) / 2 + fm.getAscent());
                g.dispose();
            }
        }

        /** Page (locator), prefix and suffix of the active reference: quiet underline fields
         *  ("Page ___ Prefix ___ Suffix ___") that only turn accent while focused. Hidden until
         *  something is chosen; they sit at the right end of the editor line, with Insert. */
        private final class LocatorBar extends JPanel {
            final JTextField page, prefix, suffix;
            boolean syncing;

            LocatorBar() {
                setOpaque(false);
                setLayout(new BoxLayout(this, BoxLayout.X_AXIS));
                page = box("locator", "Page number or other locator", "Page", 4);
                prefix = box("prefix", "Text before the citation", "Prefix", 8);
                suffix = box("suffix", "Text after the citation", "Suffix", 8);
                add(page);
                add(Box.createHorizontalStrut(8));
                add(prefix);
                add(Box.createHorizontalStrut(8));
                add(suffix);
            }

            @Override public Dimension getPreferredSize() {
                Dimension d = super.getPreferredSize();
                return new Dimension(d.width, 30);
            }

            @Override public Dimension getMaximumSize() { return getPreferredSize(); }

            /** A quiet field: placeholder text at rest, an accent underline while focused. */
            JTextField box(String key, String tip, String hint, int cols) {
                JTextField f = new JTextField(cols) {
                    String placeholder = hint;
                    @Override public Dimension getMaximumSize() { return new Dimension(getPreferredSize().width, 30); }
                    @Override protected void paintComponent(Graphics g0) {
                        Graphics2D g = smooth(g0.create());
                        boolean on = hasFocus() && isEnabled();
                        g.setColor(on ? t.accent : t.under);
                        g.fillRect(0, getHeight() - 2, getWidth(), on ? 2 : 1);
                        g.dispose();
                        super.paintComponent(g0);
                        if (getText().isEmpty() && isEnabled()) {
                            Graphics2D h = smooth(g0.create());
                            FontMetrics fm = h.getFontMetrics(getFont());
                            drawText(h, placeholder, getFont(), t.muted, 3, (getHeight() - 2 - fm.getHeight()) / 2 + fm.getAscent());
                            h.dispose();
                        }
                    }
                };
                f.setToolTipText(tip);
                f.setFont(font(12, false));
                f.setForeground(t.text);
                f.setCaretColor(t.accent);
                f.setSelectionColor(t.chip);
                f.setSelectedTextColor(t.text);
                f.setOpaque(false);
                f.setBorder(BorderFactory.createEmptyBorder(2, 3, 5, 3));
                f.addFocusListener(new java.awt.event.FocusAdapter() {
                    @Override public void focusGained(java.awt.event.FocusEvent e) { repaint(); }
                    @Override public void focusLost(java.awt.event.FocusEvent e) { repaint(); }
                });
                f.getDocument().addDocumentListener(new DocumentListener() {
                    void changed() { if (!syncing) model.setExtra(key, f.getText()); }
                    @Override public void insertUpdate(javax.swing.event.DocumentEvent e) { changed(); }
                    @Override public void removeUpdate(javax.swing.event.DocumentEvent e) { changed(); }
                    @Override public void changedUpdate(javax.swing.event.DocumentEvent e) { changed(); }
                });
                f.addKeyListener(new KeyAdapter() {
                    @Override public void keyPressed(KeyEvent e) {
                        if (e.getKeyCode() == KeyEvent.VK_ENTER) { e.consume(); finish(true); }
                        else if (e.getKeyCode() == KeyEvent.VK_ESCAPE) { e.consume(); finish(false); }
                    }
                });
                return f;
            }

            void load() {
                syncing = true;
                boolean on = model.active != null;
                page.setEnabled(on);
                prefix.setEnabled(on);
                suffix.setEnabled(on);
                page.setText(on ? model.extra("locator") : "");
                prefix.setText(on ? model.extra("prefix") : "");
                suffix.setText(on ? model.extra("suffix") : "");
                syncing = false;
            }
        }

        /** Which topic the list shows. Click to choose that topic or the whole library. */
        private final class ScopePill extends JComponent {
            final Font f = font(12, false);
            boolean hover;

            ScopePill() {
                setCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR));
                setToolTipText("Show one topic, or all references");
                addMouseListener(new MouseAdapter() {
                    @Override public void mouseEntered(MouseEvent e) { hover = true; repaint(); }
                    @Override public void mouseExited(MouseEvent e) { hover = false; repaint(); }
                    @Override public void mousePressed(MouseEvent e) { menu(); }
                });
            }

            void menu() {
                JPopupMenu menu = new JPopupMenu();
                menu.setBorder(BorderFactory.createCompoundBorder(BorderFactory.createLineBorder(t.line), BorderFactory.createEmptyBorder(4, 0, 4, 0)));
                menu.setBackground(t.card);
                for (int i = 0; i < model.scopeIds.size(); i++) {
                    String id = model.scopeIds.get(i);
                    String label = model.scopeLabels.get(i);
                    boolean on = id.equals(model.scope);
                    JMenuItem item = new JMenuItem((on ? "• " : "   ") + label);
                    item.setFont(fit(f, label));
                    item.setBackground(t.card);
                    item.setForeground(t.text);
                    item.setBorder(BorderFactory.createEmptyBorder(5, 10, 5, 16));
                    item.addActionListener(e -> {
                        model.setScope(id);
                        revalidate();
                        repaint();
                        render();
                        field.requestFocusInWindow();
                    });
                    menu.add(item);
                }
                menu.show(this, 0, getHeight() + 4);
            }

            @Override public Dimension getPreferredSize() {
                FontMetrics fm = getFontMetrics(fit(f, model.scopeLabel()));
                return new Dimension(Math.min(168, fm.stringWidth(model.scopeLabel()) + 36), 26);
            }

            @Override protected void paintComponent(Graphics g0) {
                Graphics2D g = smooth(g0.create());
                int h = 24, y = (getHeight() - h) / 2;
                g.setColor(hover || !model.scope.isEmpty() ? t.key : t.row);
                g.fill(new RoundRectangle2D.Float(0, y, getWidth(), h, 14, 14));
                FontMetrics fm = g.getFontMetrics(fit(f, model.scopeLabel()));
                drawText(g, clip(model.scopeLabel(), fm, getWidth() - 36), f, t.soft, 12, y + (h - fm.getHeight()) / 2 + fm.getAscent());
                Path2D v = new Path2D.Float();
                int cx = getWidth() - 16, cy = getHeight() / 2;
                v.moveTo(cx - 3.5, cy - 1.5); v.lineTo(cx, cy + 2); v.lineTo(cx + 3.5, cy - 1.5);
                g.setColor(t.muted);
                g.setStroke(new BasicStroke(1.4f, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
                g.draw(v);
                g.dispose();
            }
        }

        /** The style of a new document: a quiet pill that opens a menu. */
        private final class StylePill extends JComponent {
            final Font f = font(12, false);
            boolean hover;

            StylePill() {
                setCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR));
                setToolTipText("Citation style of this document");
                addMouseListener(new MouseAdapter() {
                    @Override public void mouseEntered(MouseEvent e) { hover = true; repaint(); }
                    @Override public void mouseExited(MouseEvent e) { hover = false; repaint(); }
                    @Override public void mousePressed(MouseEvent e) { menu(); }
                });
            }

            String label() { return style >= 0 ? styleLabels.get(style) : ""; }

            void menu() {
                JPopupMenu menu = new JPopupMenu();
                menu.setBorder(BorderFactory.createCompoundBorder(BorderFactory.createLineBorder(t.line), BorderFactory.createEmptyBorder(4, 0, 4, 0)));
                menu.setBackground(t.card);
                for (int i = 0; i < styleLabels.size(); i++) {
                    int index = i;
                    JMenuItem item = new JMenuItem((i == style ? "• " : "   ") + styleLabels.get(i));
                    item.setFont(fit(f, styleLabels.get(i)));
                    item.setBackground(t.card);
                    item.setForeground(t.text);
                    item.setBorder(BorderFactory.createEmptyBorder(5, 10, 5, 16));
                    item.addActionListener(e -> { style = index; revalidate(); repaint(); field.requestFocusInWindow(); });
                    menu.add(item);
                }
                menu.show(this, 0, getHeight() + 4);
            }

            @Override public Dimension getPreferredSize() {
                FontMetrics fm = getFontMetrics(fit(f, label()));
                return new Dimension(Math.min(210, fm.stringWidth(label()) + 36), 26);
            }

            @Override protected void paintComponent(Graphics g0) {
                Graphics2D g = smooth(g0.create());
                int h = 24, y = (getHeight() - h) / 2;
                g.setColor(hover ? t.key : t.row);
                g.fill(new RoundRectangle2D.Float(0, y, getWidth(), h, 14, 14));
                FontMetrics fm = g.getFontMetrics(fit(f, label()));
                drawText(g, clip(label(), fm, getWidth() - 36), f, t.soft, 12, y + (h - fm.getHeight()) / 2 + fm.getAscent());
                Path2D v = new Path2D.Float();
                int cx = getWidth() - 16, cy = getHeight() / 2;
                v.moveTo(cx - 3.5, cy - 1.5); v.lineTo(cx, cy + 2); v.lineTo(cx + 3.5, cy - 1.5);
                g.setColor(t.muted);
                g.setStroke(new BasicStroke(1.4f, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
                g.draw(v);
                g.dispose();
            }
        }

        /** The note at the left of the bottom bar. */
        private final class Note extends JComponent {
            final Font f = font(12, false);

            @Override public Dimension getPreferredSize() {
                return new Dimension(getFontMetrics(fit(f, model.note())).stringWidth(model.note()) + 4, 44);
            }
            @Override public Dimension getMaximumSize() { return getPreferredSize(); }

            @Override protected void paintComponent(Graphics g0) {
                Graphics2D g = smooth(g0.create());
                FontMetrics fm = g.getFontMetrics(fit(f, model.note()));
                drawText(g, model.note(), f, t.muted, 0, (getHeight() - fm.getHeight()) / 2 + fm.getAscent());
                g.dispose();
            }
        }

        /** Document Preferences: store citations as bookmarks (for Word with Zotero). */
        private final class Check extends JComponent {
            final Font f = font(12, false);
            final String label;

            Check(String label) {
                this.label = label;
                if (!bookmarksLocked) setCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR));
                else setToolTipText("This document already has citations, so this cannot be changed any more");
                addMouseListener(new MouseAdapter() {
                    @Override public void mousePressed(MouseEvent e) { if (!bookmarksLocked) { bookmarks = !bookmarks; repaint(); } }
                });
            }

            @Override public Dimension getPreferredSize() { return new Dimension(getFontMetrics(fit(f, label)).stringWidth(label) + 28, 44); }
            @Override public Dimension getMaximumSize() { return getPreferredSize(); }

            @Override protected void paintComponent(Graphics g0) {
                Graphics2D g = smooth(g0.create());
                int cy = getHeight() / 2;
                Shape box = new RoundRectangle2D.Float(0.5f, cy - 7.5f, 15, 15, 5, 5);
                if (bookmarks) {
                    g.setColor(bookmarksLocked ? t.muted : t.accent);
                    g.fill(box);
                    Path2D tick = new Path2D.Float();
                    tick.moveTo(4, cy + 0.3); tick.lineTo(6.8, cy + 3); tick.lineTo(11.6, cy - 3);
                    g.setColor(t.onAccent);
                    g.setStroke(new BasicStroke(1.7f, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
                    g.draw(tick);
                } else {
                    g.setColor(t.muted);
                    g.setStroke(new BasicStroke(1.2f));
                    g.draw(box);
                }
                FontMetrics fm = g.getFontMetrics(fit(f, label));
                drawText(g, label, f, bookmarksLocked ? t.muted : t.soft, 24, (getHeight() - fm.getHeight()) / 2 + fm.getAscent());
                g.dispose();
            }
        }

        /** What a key does, at the right of the bottom bar: a label and key caps; it can be clicked. */
        private final class Hint extends JComponent {
            final Font f = font(12, false);
            final String[] keys;
            final boolean strong;
            String label;
            boolean hover;

            Hint(String label, String[] keys, boolean strong, Runnable action) {
                this.label = label;
                this.keys = keys;
                this.strong = strong;
                setCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR));
                addMouseListener(new MouseAdapter() {
                    @Override public void mouseEntered(MouseEvent e) { hover = true; repaint(); }
                    @Override public void mouseExited(MouseEvent e) { hover = false; repaint(); }
                    @Override public void mousePressed(MouseEvent e) { action.run(); }
                });
            }

            @Override public Dimension getPreferredSize() {
                int w = getFontMetrics(fit(strong ? font(12, true) : f, label)).stringWidth(label) + 28;
                return new Dimension(Math.max(w, 72), 26);
            }
            @Override public Dimension getMaximumSize() { return getPreferredSize(); }

            /** A plain button: outlined, or filled with the accent for the main action. */
            @Override protected void paintComponent(Graphics g0) {
                Graphics2D g = smooth(g0.create());
                int h = getHeight(), y = 0, w = getWidth();
                Shape box = new RoundRectangle2D.Float(0.5f, y + 0.5f, w - 1, h - 1, 8, 8);
                if (strong) {
                    g.setColor(hover ? t.accentHover : t.accent);
                    g.fill(box);
                } else {
                    g.setColor(hover ? t.row : t.card);
                    g.fill(box);
                    g.setColor(t.line.darker());
                    g.setStroke(new BasicStroke(1f));
                    g.draw(box);
                }
                Font bf = strong ? font(12, true) : f;
                FontMetrics fm = g.getFontMetrics(fit(bf, label));
                drawText(g, label, bf, strong ? t.onAccent : t.text, (w - fm.stringWidth(label)) / 2, y + (h - fm.getHeight()) / 2 + fm.getAscent());
                g.dispose();
            }
        }

        /** A thin scroll bar without buttons. */
        private final class ThinBar extends BasicScrollBarUI {
            private JButton none() {
                JButton b = new JButton();
                b.setPreferredSize(new Dimension(0, 0));
                b.setMinimumSize(new Dimension(0, 0));
                b.setMaximumSize(new Dimension(0, 0));
                return b;
            }
            @Override protected JButton createDecreaseButton(int orientation) { return none(); }
            @Override protected JButton createIncreaseButton(int orientation) { return none(); }
            @Override protected void paintTrack(Graphics g, JComponent c, Rectangle r) { /* none */ }
            @Override protected void paintThumb(Graphics g0, JComponent c, Rectangle r) {
                if (r.isEmpty()) return;
                Graphics2D g = smooth(g0.create());
                g.setColor(t.dark ? new Color(0x5a5853) : new Color(0xcfcabd));
                g.fill(new RoundRectangle2D.Float(r.x + 2, r.y + 2, 6, r.height - 4, 6, 6));
                g.dispose();
            }
        }
    }
}
