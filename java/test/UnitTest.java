import java.nio.file.*;
import java.util.*;
import zotlet.*;

/**
 * Unit checks of the parts the end-to-end tests cannot reach (the picker's request/answer, the WPS
 * add-in's installer, JSON number formatting). Run by test/unit.test.js:
 *   java -cp java/build/lib/zotlet.jar java/test/UnitTest.java
 */
public class UnitTest {
    static int failures = 0;

    static void check(boolean ok, String what) {
        if (!ok) { failures++; System.out.println("FAIL " + what); }
    }

    static int u16(byte[] b, int i) { return (b[i] & 0xff) | ((b[i + 1] & 0xff) << 8); }
    static int u32(byte[] b, int i) { return (b[i] & 0xff) | ((b[i + 1] & 0xff) << 8) | ((b[i + 2] & 0xff) << 16) | ((b[i + 3] & 0xff) << 24); }

    /** Read zotlet's zip (raw deflate, UTF-8 names) back into name → bytes. */
    static Map<String, byte[]> unzipZip(byte[] zip) throws Exception {
        int end = -1;
        for (int i = zip.length - 22; i >= 0; i--) if (zip[i] == 0x50 && zip[i + 1] == 0x4b && zip[i + 2] == 0x05 && zip[i + 3] == 0x06) { end = i; break; }
        if (end < 0) throw new IllegalStateException("not a zip");
        Map<String, byte[]> files = new LinkedHashMap<>();
        int p = u32(zip, end + 16), count = u16(zip, end + 10);
        for (int k = count; k > 0; k--) {
            int comp = u32(zip, p + 20), size = u32(zip, p + 24), nameLen = u16(zip, p + 28), extra = u16(zip, p + 30), comment = u16(zip, p + 32), offset = u32(zip, p + 42);
            String name = new String(zip, p + 46, nameLen, java.nio.charset.StandardCharsets.UTF_8);
            int start = offset + 30 + u16(zip, offset + 26) + u16(zip, offset + 28);
            java.util.zip.Inflater inflater = new java.util.zip.Inflater(true);
            inflater.setInput(zip, start, comp);
            byte[] out = new byte[size];
            int got = inflater.inflate(out);
            inflater.end();
            if (got != size) throw new IllegalStateException(name + " inflated " + got + " of " + size);
            files.put(name, out);
            p += 46 + nameLen + extra + comment;
        }
        return files;
    }

    static void eq(Object actual, Object expected, String what) {
        check(Json.stringify(actual).equals(Json.stringify(expected)), what + ": expected " + Json.stringify(expected) + ", got " + Json.stringify(actual));
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) throws Exception {
        List<Object> items = Json.list(Json.parse("[{\"id\":\"he2023\",\"type\":\"article-journal\",\"title\":\"4-methylumbelliferone (4-MU) enhances drought tolerance of apple\","
            + "\"container-title\":\"Horticulture Research\",\"author\":[{\"family\":\"He\",\"given\":\"Jieqiang\"},{\"family\":\"Ma\",\"given\":\"Fengwang\"},{\"family\":\"Li\",\"given\":\"C\"}],"
            + "\"issued\":{\"date-parts\":[[2023]]},\"DOI\":\"10.1093/hr/uhad099\"},"
            + "{\"id\":\"zhi2025\",\"type\":\"article-journal\",\"title\":\"<i>MdKIN10</i>-mediated phosphorylation of MdMIEL1\",\"container-title\":\"The Plant Cell\","
            + "\"author\":[{\"family\":\"Zhi\",\"given\":\"Fang\"}],\"issued\":{\"date-parts\":[[2025]]}}]"));
        Citations.Style nature = new Citations.Style(), cell = new Citations.Style();
        nature.id = "nature"; nature.label = "Nature"; cell.id = "cell"; cell.label = "Cell";
        List<Citations.Style> styles = Arrays.asList(nature, cell);

        // The native picker's request: plain labels, newest first, searchable by project name.
        Map<String, Object> spec = Picker.nativeSpec(Json.obj("mode", "cite", "style", "nature", "askStyle", true, "items", items, "selected", Json.arr("he2023")),
            styles, Json.arr(Json.obj("name", "Cold paper", "itemIds", Json.arr("zhi2025"))));
        List<Object> out = Json.list(spec.get("items"));
        eq(Json.map(out.get(0)).get("id"), "zhi2025", "newest first");
        eq(Json.map(out.get(0)).get("title"), "MdKIN10-mediated phosphorylation of MdMIEL1", "plain title");
        eq(Json.map(out.get(0)).get("detail"), "Zhi 2025", "detail");
        eq(Json.map(out.get(1)).get("short"), "He et al. 2023", "short label");
        check(((String) Json.map(out.get(0)).get("search")).contains("cold paper"), "project names are searchable");
        check(((String) Json.map(out.get(1)).get("search")).contains("10.1093/hr/uhad099"), "DOIs are searchable");
        eq(spec.get("selected"), Json.arr("he2023"), "selected");
        eq(Picker.nativeSpec(Json.obj("mode", "style", "style", "cell", "bookmarks", false, "bookmarksLocked", true), styles, null),
            Json.obj("mode", "style", "style", "cell", "askStyle", false, "styles", Json.arr(Json.obj("id", "nature", "label", "Nature"), Json.obj("id", "cell", "label", "Cell")),
                "bookmarks", false, "bookmarksLocked", true), "style mode");

        Map<String, Object> book = Json.obj("id", "book1", "title", "Edited volume", "type", "book",
            "editor", Json.arr(Json.obj("family", "First"), Json.obj("given", "Grace", "family", "Hopper")));
        QuickPick.Model byEditor = new QuickPick.Model(Picker.nativeSpec(Json.obj("mode", "cite", "items", Json.arr(book)), styles, null));
        byEditor.filter("hopper grace");
        check(byEditor.rows.size() == 1 && "book1".equals(byEditor.highlighted().get("id")), "search includes the second editor");

        // Its answers are checked against the request.
        Map<String, Object> cite = Json.obj("mode", "cite", "items", items);
        List<String> natureOnly = Arrays.asList("nature");
        check(Picker.parseResult("", cite, natureOnly) == null, "empty answer = cancelled");
        eq(Picker.parseResult("{\"ids\":[\"zhi2025\",\"ghost\"],\"style\":\"nature\"}\n", cite, natureOnly), Json.obj("ids", Json.arr("zhi2025"), "style", "nature"), "unknown ids dropped");
        eq(Picker.parseResult("{\"ids\":[\"he2023\"],\"style\":\"apa\"}", cite, natureOnly), Json.obj("ids", Json.arr("he2023")), "unknown style ignored");
        check(Picker.parseResult("{\"ids\":[]}", cite, natureOnly) == null, "no ids = cancelled");
        eq(Picker.parseResult("{\"ids\":[\"he2023\"],\"citationItems\":[{\"id\":\"he2023\",\"locator\":\"12\",\"prefix\":\"see\"}]}", cite, natureOnly),
            Json.obj("ids", Json.arr("he2023"), "citationItems", Json.arr(Json.obj("id", "he2023", "locator", "12", "prefix", "see"))), "locator fields are kept");
        eq(Picker.parseResult("{\"style\":\"cell\",\"bookmarks\":true}", Json.obj("mode", "style"), Arrays.asList("cell")), Json.obj("style", "cell", "bookmarks", true), "style answer");
        try { Picker.parseResult("execution error: -1743", cite, new ArrayList<>()); check(false, "garbage must throw"); }
        catch (RuntimeException e) { check(e.getMessage().contains("unexpected"), "garbage message"); }

        // Java's own pop-up (QuickPick): what the keys do, without a window.
        QuickPick.Model m = new QuickPick.Model(spec);
        eq(m.chosen, Arrays.asList("he2023"), "the citation being edited is preselected");
        check(m.rows.size() == 2 && m.cursor == 0, "all rows, first highlighted");
        m.filter("plant  CELL");
        check(m.rows.size() == 1 && "zhi2025".equals(m.highlighted().get("id")), "every word must match");
        eq(m.enter("plant cell", false), "finish", "Enter with a search inserts");
        m.add(); m.add();
        eq(m.chosen, Arrays.asList("he2023", "zhi2025"), "added once");
        m.filter("");
        eq(m.enter("", false), "finish", "Enter on an empty search inserts");
        eq(m.enter("apple", true), "finish", "Ctrl/Cmd Enter inserts");
        check(m.status().startsWith("Citing: He et al. 2023; Zhi 2025"), "status names the citation: " + m.status());
        eq(m.result("cell", null), Json.obj("ids", Json.arr("he2023", "zhi2025"), "style", "cell",
            "citationItems", Json.arr(Json.obj("id", "he2023"), Json.obj("id", "zhi2025"))), "answer");
        check(m.removeLast() && m.removeLast() && !m.removeLast(), "backspace removes the last, then nothing");
        m.filter("");
        String r0 = (String) m.rows.get(0).get("id"), r1 = (String) m.rows.get(1).get("id");
        m.toggle(0); m.toggle(1);
        eq(m.chosen, Arrays.asList(r0, r1), "a click puts a reference in: several can be chosen by clicking");
        m.toggle(0);
        eq(m.chosen, Arrays.asList(r1), "a second click takes it out");
        m.toggle(0);
        eq(m.chosen, Arrays.asList(r1, r0), "and in again, now last");
        m.chosen.clear();
        m.filter("nothing matches this");
        check(m.highlighted() == null && m.result(null, null) == null, "nothing to insert");
        m.filter("4-mu"); m.move(5); m.move(-9);
        eq(m.result(null, null), Json.obj("ids", Json.arr("he2023"), "citationItems", Json.arr(Json.obj("id", "he2023"))), "Enter with nothing chosen takes the highlighted reference");
        // A citation being edited keeps the page / prefix / suffix it already has (the picker no longer edits them).
        QuickPick.Model keptModel = new QuickPick.Model(Json.obj("mode", "cite", "style", "nature", "askStyle", false, "items", items, "selected", Json.arr("he2023"),
            "selectedItems", Json.arr(Json.obj("id", "he2023", "locator", "737", "label", "page", "prefix", "see", "suffix", "for details"))));
        eq(Json.list(keptModel.result(null, null).get("citationItems")).get(0),
            Json.obj("id", "he2023", "locator", "737", "label", "page", "prefix", "see", "suffix", "for details"), "existing locator / prefix / suffix are handed back unchanged");
        QuickPick.Model plainModel = new QuickPick.Model(Json.obj("mode", "cite", "style", "nature", "askStyle", false, "items", items, "selected", Json.arr("he2023")));
        eq(Json.list(plainModel.result(null, null).get("citationItems")).get(0), Json.obj("id", "he2023"), "a citation without them gets only its id");
        QuickPick.Model sm = new QuickPick.Model(Picker.nativeSpec(Json.obj("mode", "style", "style", "cell", "bookmarks", false), styles, null));
        check("cell".equals(sm.highlighted().get("id")), "the document's style is highlighted");
        sm.filter("nat");
        eq(sm.result(null, true), Json.obj("style", "nature", "bookmarks", true), "style answer");
        eq(Picker.mode(), System.getenv("ZOTLET_PICKER") == null ? "auto" : Picker.mode(), "picker mode");
        // A current topic lists that topic and everything filed under it; All references lists the library.
        Map<String, Object> scoped = Picker.nativeSpec(Json.obj("mode", "cite", "topic", "cold", "items", items),
            styles, Json.arr(
                Json.obj("id", "cold", "name", "Cold paper", "itemIds", Json.arr("zhi2025")),
                Json.obj("id", "heat", "name", "Heat", "parent", "cold", "itemIds", Json.arr("he2023"))));
        check("cold".equals(scoped.get("topic")), "the open topic is passed through");
        QuickPick.Model topicModel = new QuickPick.Model(scoped);
        check(topicModel.rows.size() == 2, "a topic includes its sub-topics: " + topicModel.rows.size());
        topicModel.setScope("heat");
        check(topicModel.rows.size() == 1 && "he2023".equals(topicModel.rows.get(0).get("id")), "a sub-topic lists only its own references");
        topicModel.setScope("");
        check(topicModel.rows.size() == 2 && topicModel.scopeLabel().equals("All references"), "switching back lists every reference");
        topicModel.setScope("missing");
        check(topicModel.scope.isEmpty() && topicModel.rows.size() == 2, "an unknown topic is the whole library");

        String expectedVersion = "dev";
        for (String line : Files.readAllLines(Paths.get("package.json"))) {
            java.util.regex.Matcher versionLine = java.util.regex.Pattern.compile("\"version\"\\s*:\\s*\"([^\"]+)\"").matcher(line);
            if (versionLine.find()) { expectedVersion = versionLine.group(1); break; }
        }
        check(expectedVersion.equals(Version.current()), "version stamp " + Version.current() + " matches package.json " + expectedVersion);
        check(Integration.noCitationsMessage().contains("No citations found in this document")
            && Integration.noCitationsMessage().contains("本文没有找到引用"), "empty-refresh notice is bilingual");
        check(Integration.noCitationsMessage(true).contains("The bibliography has been cleared")
            && Integration.noCitationsMessage(true).contains("已清空参考文献"), "empty-refresh notice mentions a cleared bibliography");
        check(!Integration.noCitationsMessage(false).contains("cleared"), "notice without a bibliography stays the original wording");

        eq(Rtf.normalizeCitation("\\super see 1 for details\\nosupersub{}"), "{\\super see\\~1\\~for\\~details}", "RTF superscript is one group, spaces are non-breaking");
        eq(Rtf.normalizeCitation("{\\rtf \\super see 1 for details\\nosupersub{}}"), "{\\rtf {\\super see\\~1\\~for\\~details}}", "RTF wrapper is kept");
        eq(Rtf.normalizeCitation("plain"), "plain", "plain text is unchanged");

        // Refresh with no citations still clears existing bibliography fields (Zotero does the same).
        List<String> setText = new ArrayList<>();
        Map<String, Object> refreshOpts = new LinkedHashMap<>();
        refreshOpts.put("fieldType", "ReferenceMark");
        Integration.Rpc emptyDoc = (method, a) -> {
            if ("Document.getFields".equals(method)) return Json.arr(Json.arr("bib1"), Json.arr("BIBL {\"uncited\":[],\"omitted\":[],\"custom\":[]} CSL_BIBLIOGRAPHY"));
            if ("Field.setText".equals(method)) { setText.add(Json.stringify(a)); return null; }
            throw new AssertionError("unexpected " + method);
        };
        int n = Integration.refresh("doc", "nature", emptyDoc, refreshOpts, null);
        check(n == 0, "refresh with no citations returns 0");
        check(Boolean.TRUE.equals(refreshOpts.get("clearedBibliography")), "clearedBibliography is set when a bibliography field was emptied");
        eq(setText, Json.arr(Json.stringify(Json.arr("doc", "bib1", "", false))), "empty refresh clears the bibliography field");

        List<String> noBibCalls = new ArrayList<>();
        Map<String, Object> noBibOpts = new LinkedHashMap<>();
        noBibOpts.put("fieldType", "ReferenceMark");
        Integration.Rpc noFields = (method, a) -> {
            if ("Document.getFields".equals(method)) return Json.arr(Json.arr(), Json.arr());
            noBibCalls.add(method);
            return null;
        };
        check(Integration.refresh("doc", "nature", noFields, noBibOpts, null) == 0, "refresh with no fields returns 0");
        check(!Json.truthy(noBibOpts.get("clearedBibliography")), "clearedBibliography is false when there was no bibliography");
        check(noBibCalls.isEmpty(), "no Field.setText when there is nothing to clear");

        // Locator rendering for the bundled styles (the GB/T ones: test fixtures, installed under Styles), and Nature affix RTF as one superscript run.
        Path root = Paths.get("").toAbsolutePath();
        check(Files.isDirectory(root.resolve("styles")), "unit tests run from the repository root");
        Home home = Home.at(root);
        Path tmp = Files.createTempDirectory("zotlet-unit");
        Citations citations = new Citations(home, tmp);
        Map<String, Object> watson = Json.map(Json.parse("{\"id\":\"w1953\",\"type\":\"article-journal\",\"title\":\"Molecular structure of nucleic acids\",\"author\":[{\"family\":\"Watson\",\"given\":\"J\"},{\"family\":\"Crick\",\"given\":\"F\"}],\"issued\":{\"date-parts\":[[1953]]}}"));
        Citations.Collection col = new Citations.Collection();
        col.put("w1953", watson);
        // A real note style exposes the first occurrence's note number on subsequent citations.
        Citations.Style notesStyle = new Citations.Style();
        notesStyle.id = "notes";
        notesStyle.file = tmp.resolve("notes.csl");
        Files.writeString(notesStyle.file, "<style xmlns=\"http://purl.org/net/xbiblio/csl\" version=\"1.0\" class=\"note\">"
            + "<info><title>Notes</title><id>http://www.zotero.org/styles/notes</id></info>"
            + "<citation><layout><text variable=\"title\"/><choose><if position=\"subsequent\">"
            + "<text variable=\"first-reference-note-number\" prefix=\" note \"/></if></choose>"
            + "</layout></citation></style>");
        Integration.Ctx notesCtx = new Integration.Ctx() {
            public List<Map<String, Object>> items() { return Arrays.asList(watson); }
            public List<Citations.Style> styles() { return Arrays.asList(notesStyle); }
            public Citations citations() { return citations; }
            public void installStyle(String uri) { throw new AssertionError(uri); }
            public Map<String, Object> pick(Map<String, Object> request) { throw new AssertionError("unexpected picker"); }
        };
        String noteCode = "ITEM CSL_CITATION " + Json.stringify(Json.obj("citationItems", Json.arr(Json.obj("id", "w1953"))));
        List<Object> noteFields = Json.arr(Json.arr("f1", "f2"), Json.arr(noteCode, noteCode), Json.arr(3L, 5L));
        List<Object> props = new ArrayList<>();
        Integration.Rpc notesDoc = (method, a) -> {
            if ("Document.getFields".equals(method)) return noteFields;
            if ("Field.setText".equals(method)) return null;
            if ("Field.setCode".equals(method)) {
                String code = (String) a.get(2);
                props.add(Json.map(Json.parse(code.substring(code.indexOf('{')))).get("properties"));
                return null;
            }
            throw new AssertionError(method);
        };
        Map<String, Object> noteOpts = Json.obj("fieldType", "Field", "outputFormat", "html");
        Integration.refresh("doc", "notes", notesDoc, noteOpts, notesCtx);
        eq(Json.map(props.get(0)).get("noteIndex"), 3L, "first footnote index");
        eq(Json.map(props.get(1)).get("noteIndex"), 5L, "second footnote index");
        check(Json.jsString(Json.map(props.get(1)).get("plainCitation")).contains("note 3"), "citeproc sees the first note index: " + props);
        for (boolean absent : new boolean[]{false, true}) {
            if (absent) noteFields.remove(2); else noteFields.set(2, Json.arr(1L));
            props.clear();
            Integration.refresh("doc", "notes", notesDoc, noteOpts, notesCtx);
            eq(Json.map(props.get(1)).get("noteIndex"), 0L, "short or absent note list falls back to body text");
        }
        List<Object> located = new ArrayList<>();
        located.add(Json.obj("citationID", "c1", "citationItems", Json.arr(Json.obj("id", "w1953", "locator", "737", "label", "page")), "properties", Json.obj("noteIndex", 0L)));
        Path fixtureStyles = root.resolve("test/fixtures/styles");
        java.util.function.Function<Path, String> textOf = (file) -> {
            try {
                return Json.jsString(Json.map(citations.render(file, col, located, "text").get(1).get(0)).get("c1"));
            } catch (Exception e) { throw new RuntimeException(e); }
        };
        eq(textOf.apply(home.styles.resolve("nature.csl")), "1, p. 737", "Nature in-text locator");
        eq(textOf.apply(home.styles.resolve("cell.csl")), "1, p. 737", "Cell in-text locator");
        eq(textOf.apply(home.styles.resolve("science.csl")), "(1, p. 737)", "Science in-text locator stays inside the parentheses");
        eq(textOf.apply(home.styles.resolve("pnas.csl")), "(1)", "PNAS is the official style: the citation number in parentheses, no in-text locator");
        eq(textOf.apply(fixtureStyles.resolve("gb-t-7714-2015-numeric-bilingual.csl")), "[1]737", "GB/T numeric locator is a superscript page after the bracket");
        eq(textOf.apply(fixtureStyles.resolve("gb-t-7714-2015-author-date-bilingual.csl")), "（Watson and Crick，1953）737", "GB/T author-year locator follows the closing parenthesis");
        check(Files.isRegularFile(home.styles.resolve("pnas.csl")) && !Files.exists(home.styles.resolve("gb-t-7714-2015-numeric-bilingual.csl")),
            "the bundled styles are nature, science, cell and pnas (the GB/T styles are no longer bundled)");

        List<Object> affixes = new ArrayList<>();
        affixes.add(Json.obj("citationID", "c1", "citationItems", Json.arr(Json.obj("id", "w1953", "prefix", "see", "suffix", "for details")), "properties", Json.obj("noteIndex", 0L)));
        String natureRtf = Json.jsString(Json.map(citations.render(home.styles.resolve("nature.csl"), col, affixes, "rtf").get(0).get(0)).get("c1"));
        check(natureRtf.contains("{\\super ") && natureRtf.contains("details}") && !natureRtf.contains("\\nosupersub"), "Nature affix RTF is one superscript group: " + natureRtf);
        check(natureRtf.contains("see") && natureRtf.contains("1") && natureRtf.contains("for") && natureRtf.contains("details"), "Nature affix RTF includes prefix, number and suffix: " + natureRtf);
        check(!natureRtf.matches(".*details\\\\nosupersub.*") && natureRtf.contains("\\~"), "spaces inside the superscript are non-breaking: " + natureRtf);
        String natureHtml = Json.jsString(Json.map(citations.render(home.styles.resolve("nature.csl"), col, affixes, "html").get(0).get(0)).get("c1"));
        eq(natureHtml, "<sup>see 1 for details</sup>", "Nature affix HTML is one superscript element");

        // label "page" is kept when a locator is set (and omitted when it is not).
        eq(Picker.citationItemsFrom(Json.arr(Json.obj("id", "w1953", "locator", "737", "label", "page", "prefix", "see", "suffix", "for details")), new java.util.LinkedHashSet<>(Arrays.asList("w1953"))),
            Json.arr(Json.obj("id", "w1953", "locator", "737", "label", "page", "prefix", "see", "suffix", "for details")), "locator label is passed through to citeproc");

        // Chinese references: names whole and "等" in the picker, surnames in pinyin for ids, names split, language.
        List<Object> zh = Json.list(Json.parse("[{\"id\":\"wang2021\",\"title\":\"苹果\",\"author\":[{\"family\":\"王\",\"given\":\"小明\"},{\"family\":\"赵\",\"given\":\"四\"},{\"family\":\"孙\",\"given\":\"五\"}],\"issued\":{\"date-parts\":[[2021]]}}]"));
        eq(Json.map(Json.list(Picker.nativeSpec(Json.obj("mode", "cite", "items", zh), styles, null).get("items")).get(0)).get("detail"), "王小明 等 2021", "Chinese authors in the picker");
        eq(Metadata.citationKey(Json.map(zh.get(0)), new java.util.HashSet<>()), "wang2021", "pinyin key");
        eq(Metadata.citationKey(Json.obj("author", Json.arr(Json.obj("literal", "欧阳修")), "issued", Json.obj("date-parts", Json.arr(Json.arr(1050.0)))), new java.util.HashSet<>()), "ouyang1050", "compound surname");
        eq(Metadata.hanName("欧阳小明"), Json.obj("family", "欧阳", "given", "小明"), "compound surname split");
        eq(Metadata.hanName("张三"), Json.obj("family", "张", "given", "三"), "name split");
        check(Metadata.hanName("中国科学技术协会") == null && Metadata.hanName("Smith") == null, "organisations and Latin names are left alone");
        eq(Metadata.languageOf("苹果抗旱"), "zh-CN", "Chinese title");
        eq(Metadata.languageOf("リンゴの研究"), "ja", "Japanese title");
        check(Metadata.languageOf("Apple") == null, "other titles: unknown");
        check(Refs.detect("10.1016/j.plaphy.2026.111729\nPMID: 31452104") == null, "identifiers are not a reference list");

        // WPS add-in installer: the add-in list keeps every other add-in byte for byte; only zotlet's entry is replaced.
        String entry1 = Wps.entry(23121, "1.0.0"), entry2 = Wps.entry(23121, "1.0.1");
        check(entry1.equals("<jsplugin name=\"zotlet\" type=\"wps\" url=\"http://127.0.0.1:23121/wps/\" version=\"1.0.0\" enable=\"enable_dev\" install=\"null\"/>"), "the list entry: " + entry1);
        String wpsOthers = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<jsplugins>\n  <jsplugin name=\"other\" type=\"wps\" url=\"http://127.0.0.1:3888/\" version=\"1.0\" enable=\"enable_dev\" install=\"null\"/>\n</jsplugins>\n";
        String wpsMerged = Wps.mergeList(wpsOthers, entry1, "publish.xml");
        check(wpsMerged.contains("<jsplugin name=\"other\" type=\"wps\" url=\"http://127.0.0.1:3888/\" version=\"1.0\" enable=\"enable_dev\" install=\"null\"/>"), "another add-in is kept as it was");
        check(wpsMerged.indexOf("name=\"other\"") < wpsMerged.indexOf("name=\"zotlet\"") && wpsMerged.endsWith("</jsplugins>\n"), "zotlet's entry is added before the end: " + wpsMerged);
        String wpsAgain = Wps.mergeList(wpsMerged, entry2, "publish.xml");
        check(!wpsAgain.contains("1.0.0") && wpsAgain.split("name=\"zotlet\"", -1).length == 2 && wpsAgain.contains("name=\"other\""), "installing wpsAgain replaces the entry and keeps the other add-in: " + wpsAgain);
        String wpsCreated = Wps.mergeList(null, entry1, "publish.xml");
        check(wpsCreated.startsWith("<?xml") && wpsCreated.contains("<jsplugins>") && wpsCreated.contains(entry1), "a missing list is wpsCreated: " + wpsCreated);
        String wpsPaired = Wps.mergeList("<jsplugins><jsplugin name=\"zotlet\">x</jsplugin><jsplugin name=\"other\"/></jsplugins>", entry1, "publish.xml");
        check(wpsPaired.equals("<jsplugins><jsplugin name=\"other\"/>  " + entry1 + "\n</jsplugins>"), "an entry with a closing tag is replaced too: " + wpsPaired);
        String wpsEmpty = Wps.mergeList("<jsplugins>\n</jsplugins>", entry1, "publish.xml");
        check(wpsEmpty.equals("<jsplugins>\n  " + entry1 + "\n</jsplugins>"), "an empty list gets the entry: " + wpsEmpty);
        String indented = Wps.mergeList("<jsplugins>\n  <jsplugin name=\"zotlet\" version=\"1.0.0\"/>\n  <jsplugin name=\"other\"/>\n</jsplugins>\n", entry2, "publish.xml");
        check(indented.equals("<jsplugins>\n  <jsplugin name=\"other\"/>\n  " + entry2 + "\n</jsplugins>\n"), "a pretty-printed list keeps its shape: " + indented);
        String displayName = Wps.mergeList("<jsplugins><jsplugin displayName=\"zotlet\" name=\"other\"/></jsplugins>", entry1, "publish.xml");
        check(displayName.startsWith("<jsplugins><jsplugin displayName=\"zotlet\" name=\"other\"/>"), "only the name attribute counts: " + displayName);
        try { Wps.mergeList("<html>not a list</html>", entry1, "publish.xml"); check(false, "a file that is no add-in list must throw"); }
        catch (java.io.IOException e) { check(e.getMessage().startsWith("publish.xml") && e.getMessage().contains("left alone"), "the message names the file: " + e.getMessage()); }
        Path wpsAddons = Files.createTempDirectory("zotlet-wps");
        try {
            Files.createDirectories(wpsAddons.resolve("zotlet_0.13.0"));
            Files.write(wpsAddons.resolve("zotlet_0.13.0/old.txt"), "old".getBytes(java.nio.charset.StandardCharsets.UTF_8));
            Files.createDirectories(wpsAddons.resolve("other_1.0"));
            Files.write(wpsAddons.resolve("other_1.0/keep.txt"), "keep".getBytes(java.nio.charset.StandardCharsets.UTF_8));
            Wps.removeOld(wpsAddons);
            check(!Files.exists(wpsAddons.resolve("zotlet_0.13.0")) && Files.exists(wpsAddons.resolve("other_1.0/keep.txt")), "old zotlet folders go, other add-ins stay");
            Path wpsTarget = wpsAddons.resolve("zotlet_1.0.0");
            Wps.copyTree(home.wps, wpsTarget);
            check(Files.isRegularFile(wpsTarget.resolve("index.html")) && Files.isRegularFile(wpsTarget.resolve("ribbon.xml")) && Files.isRegularFile(wpsTarget.resolve("main.js"))
                && Files.isRegularFile(wpsTarget.resolve("wps.js")) && Wps.sameTree(home.wps, wpsTarget), "the add-in is copied as a whole");
            Files.write(wpsTarget.resolve("wps.js"), "changed".getBytes(java.nio.charset.StandardCharsets.UTF_8));
            check(!Wps.sameTree(home.wps, wpsTarget), "a changed copy is not the same");
            Wps.writeList(wpsAddons.resolve("publish.xml"), entry1);
            check(Wps.listHas(wpsAddons.resolve("publish.xml"), entry1), "the new list has zotlet's entry");
            Wps.writeList(wpsAddons.resolve("publish.xml"), entry2);
            check(Wps.listHas(wpsAddons.resolve("publish.xml"), entry2) && !Wps.listHas(wpsAddons.resolve("publish.xml"), entry1), "a second install replaces the entry");
            Files.writeString(wpsAddons.resolve("jsplugins.xml"), "<broken>");
            try { Wps.writeList(wpsAddons.resolve("jsplugins.xml"), entry1); check(false, "a broken list must not be written"); }
            catch (java.io.IOException e) { check(Files.readString(wpsAddons.resolve("jsplugins.xml")).equals("<broken>"), "a broken list is left alone"); }
            check(!Files.exists(wpsAddons.resolve("jsplugins.xml.zotlet-tmp")) && !Files.exists(wpsAddons.resolve("publish.xml.zotlet-tmp")), "no temporary file is left behind");
            Wps.deleteTree(wpsAddons.resolve("zotlet_1.0.0"));
            check(!Files.exists(wpsTarget), "the copy can be removed");
        } finally {
            Wps.deleteTree(wpsAddons);
        }

        // ZOTERO_PREF_n pieces: at most 255 UTF-16 units, never ending inside a surrogate pair.
        StringBuilder a255 = new StringBuilder();
        for (int i = 0; i < 255; i++) a255.append('a');
        eq(Wps.propertyChunks("abc"), Json.arr("abc"), "a short value is one piece");
        eq(Wps.propertyChunks(a255 + "b"), Json.arr(a255.toString(), "b"), "255 units, then the rest");
        eq(Wps.propertyChunks(a255.toString()), Json.arr(a255.toString()), "exactly 255 units is one piece");
        List<String> pieces = Wps.propertyChunks(a255.substring(0, 254) + "\uD83D\uDE00x");
        check(pieces.size() == 2 && pieces.get(0).length() == 254 && pieces.get(1).equals("\uD83D\uDE00x"), "the cut moves back before a high surrogate: " + pieces.size());
        pieces = Wps.propertyChunks(a255.substring(0, 254) + "\uD83D\uDE00" + a255 + a255.substring(0, 45));
        check(pieces.size() == 3 && pieces.get(0).length() == 254 && pieces.get(1).length() == 255 && pieces.get(1).startsWith("\uD83D\uDE00") && pieces.get(2).length() == 47,
            "the next piece starts with the pair: " + pieces.size());
        for (String piece : pieces) check(!Character.isHighSurrogate(piece.charAt(piece.length() - 1)) && piece.length() <= 255, "no piece ends in a high surrogate or is too long");
        eq(Wps.propertyChunks(""), Json.arr(), "an empty value has no pieces");
        check("中文".equals(String.join("", Wps.propertyChunks("中文"))), "plain text round-trips");

        // PDFs: a copy lives under files/, a link is only a path, and a link is never deleted.
        Path attDir = Files.createTempDirectory("zotlet-att");
        try {
            Attachments att = new Attachments(attDir);
            byte[] pdf = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".getBytes(java.nio.charset.StandardCharsets.ISO_8859_1);
            Map<String, Object> copied = Json.map(att.attachBytes("zhang2026", "Paper.pdf", pdf).get("file"));
            check(Boolean.TRUE.equals(copied.get("primary")) && "copy".equals(copied.get("mode")), "first PDF is the primary copy");
            Path stored = Path.of((String) copied.get("path"));
            check(stored.startsWith(attDir.resolve("files")) && Files.exists(stored), "copy is stored under files/: " + stored);
            Path original = attDir.resolve("original.pdf");
            Files.write(original, pdf);
            byte[] before = Files.readAllBytes(original);
            Map<String, Object> linked = Json.map(att.attachPath("zhang2026", "link", original.toString()).get("file"));
            check(Boolean.FALSE.equals(linked.get("primary")) && original.toString().equals(linked.get("path")), "link records the original path and is not primary");
            check(java.util.Arrays.equals(before, Files.readAllBytes(original)), "linking does not modify the original");
            long copies;
            try (java.util.stream.Stream<Path> listing = Files.list(attDir.resolve("files").resolve("zhang2026"))) { copies = listing.count(); }
            check(copies == 1, "link mode does not add another file, copies=" + copies);
            att.setPrimary((String) linked.get("id"));
            List<Object> listed = att.publicList(new java.util.HashSet<>(java.util.Arrays.asList("zhang2026")));
            Map<String, Object> nowPrimary = null;
            for (Object o : listed) if (linked.get("id").equals(Json.map(o).get("id"))) nowPrimary = Json.map(o);
            check(nowPrimary != null && Boolean.TRUE.equals(nowPrimary.get("primary")) && Boolean.TRUE.equals(nowPrimary.get("exists")), "primary can be changed");
            List<Path> opened = new ArrayList<>();
            Map<String, Object> openedOk = att.open("zhang2026", opened::add);
            check(Boolean.TRUE.equals(openedOk.get("ok")) && opened.size() == 1, "open hands the primary path to the opener");
            Files.delete(original);
            Map<String, Object> missing = att.open("zhang2026", opened::add);
            check(Boolean.FALSE.equals(missing.get("ok")) && Boolean.TRUE.equals(missing.get("missing")) && opened.size() == 1, "a missing file is reported and not opened");
            Path moved = attDir.resolve("moved.pdf");
            Files.write(moved, pdf);
            Map<String, Object> replaced = Json.map(att.replace((String) linked.get("id"), "link", moved.toString()).get("file"));
            check(moved.toString().equals(replaced.get("path")) && Files.exists(moved), "relink updates the path and keeps the file");
            Map<String, Object> detachedCopy = att.detach((String) copied.get("id"));
            check(Boolean.TRUE.equals(detachedCopy.get("deletedCopy")) && !Files.exists(stored), "removing a copy deletes the stored file");
            Map<String, Object> detachedLink = att.detach((String) linked.get("id"));
            check(Boolean.FALSE.equals(detachedLink.get("deletedCopy")) && Files.exists(moved), "removing a link leaves the original");
            Map<String, Object> again = Json.map(att.attachBytes("kept2020", "../secret.pdf", pdf).get("file"));
            Path kept = Path.of((String) again.get("path"));
            check(kept.startsWith(attDir.resolve("files").toAbsolutePath().normalize()) && "secret.pdf".equals(String.valueOf(kept.getFileName())), "item ids and names cannot escape files/: " + kept);
            check(att.forgetItems(java.util.Arrays.asList("kept2020"), false) == 0 && Files.exists(kept), "keeping copies leaves the file on disk");
            check(att.publicList(new java.util.HashSet<>(java.util.Arrays.asList("kept2020"))).isEmpty(), "the attachment record is gone");
            Map<String, Object> doomed = Json.map(att.attachBytes("gone2020", "Gone.pdf", pdf).get("file"));
            Path doomedPath = Path.of((String) doomed.get("path"));
            att.attachPath("gone2020", "link", moved.toString());
            check(att.forgetItems(java.util.Arrays.asList("gone2020"), true) == 1 && !Files.exists(doomedPath) && Files.exists(moved), "delete copies removes only stored copies");
            try { att.attachBytes("zhang2026", "notes.pdf", "hello".getBytes(java.nio.charset.StandardCharsets.UTF_8)); check(false, "non-pdf must fail"); }
            catch (UserError e) { check(e.getMessage().contains("not a PDF"), "non-pdf message"); }
            try { att.attachBytes("zhang2026", "big.pdf", pdf, 4); check(false, "oversize must fail"); }
            catch (UserError e) { check(e.getMessage().contains("too large"), "oversize message"); }
            System.setProperty("zotlet.headless", "1");
            try {
                NativeDialog.choosePdf("Choose a PDF");
                check(false, "headless must not open a dialog");
            } catch (UserError e) {
                check(e.getMessage().contains("No desktop"), "headless chooser: " + e.getMessage());
            } finally { System.clearProperty("zotlet.headless"); }

            byte[] paper = pdf;
            Map<String, Object> exportedCopy = Json.map(att.attachBytes("alpha2020", "Paper.pdf", paper).get("file"));
            check(exportedCopy.get("path") != null, "export fixture has a stored copy");
            Path link = attDir.resolve("linked.pdf");
            Files.write(link, paper);
            att.attachPath("alpha2020", "link", link.toString());
            Files.delete(link);
            Path keptLink = attDir.resolve("kept.pdf");
            Files.write(keptLink, paper);
            att.attachPath("alpha2020", "link", keptLink.toString());
            att.attachBytes("beta2020", "Other.pdf", paper);
            List<Attachments.PdfEntry> mine = att.forExport(Arrays.asList("alpha2020"));
            check(mine.size() == 3, "export lists the copy, the missing link and the reachable link: " + mine.size());
            List<Map<String, Object>> alpha = Arrays.asList(Json.obj("id", "alpha2020", "type", "article-journal", "title", "Alpha"));
            byte[] changed = Arrays.copyOf(paper, paper.length + 1);
            Files.write(keptLink, changed);
            try {
                Export.zip(Collections.nCopies(65536, new Object[]{"x", ""}));
                check(false, "a classic zip must reject too many entries");
            } catch (UserError e) { check(e.status == 413 && e.getMessage().contains("Export by topic"), "zip size error"); }
            byte[] withPdfs = Export.toZip(alpha, "Topic", mine);
            Map<String, byte[]> zipped = unzipZip(withPdfs);
            String readme = new String(zipped.get("README.txt"), java.nio.charset.StandardCharsets.UTF_8);
            check(readme.contains("included: files/alpha2020/Paper.pdf (stored copy \"Paper.pdf\")"), "readme lists the stored copy: " + readme);
            check(readme.contains("missing: \"linked.pdf\" (linked file not found:"), "readme lists the missing link: " + readme);
            check(readme.contains("included: files/alpha2020/kept.pdf (linked original \"kept.pdf\")"), "readme lists the reachable link: " + readme);
            check(!readme.contains("Other.pdf"), "a PDF from another reference is not listed");
            check(java.util.Arrays.equals(paper, zipped.get("files/alpha2020/Paper.pdf")), "stored copy bytes round-trip");
            check(java.util.Arrays.equals(changed, zipped.get("files/alpha2020/kept.pdf")), "PDF bytes read lazily during compression");
            check(!zipped.containsKey("files/beta2020/Other.pdf"), "the other reference's PDF is not in this zip");
            String plain = new String(unzipZip(Export.toZip(alpha, "Topic")).get("README.txt"), java.nio.charset.StandardCharsets.UTF_8);
            check(!plain.contains("\r\nPDFs\r\n"), "without the PDF option the zip stays bibliographic");
            String none = new String(unzipZip(Export.toZip(alpha, "Topic", att.forExport(Arrays.asList("gamma")))).get("README.txt"), java.nio.charset.StandardCharsets.UTF_8);
            check(none.contains("No PDFs are attached to these references."), "an explicit PDF export with none attached says so");

            if (!java.awt.GraphicsEnvironment.isHeadless()) {
                java.awt.Frame chooser = NativeDialog.chooserOwner();
                try {
                    check(chooser.isAlwaysOnTop() && chooser.isUndecorated(), "chooser owner is an always-on-top undecorated frame");
                    check(chooser.getType() == java.awt.Window.Type.UTILITY, "chooser owner is a utility window");
                    NativeDialog.raiseChooser(chooser);
                    check(chooser.isVisible() && chooser.isFocusable(), "chooser owner is shown and can take focus");
                } finally { chooser.dispose(); }
            }
        } finally {
            try (java.util.stream.Stream<Path> walk = Files.walk(attDir)) {
                walk.sorted(java.util.Comparator.reverseOrder()).forEach(p -> { try { Files.deleteIfExists(p); } catch (java.io.IOException e) { /* temp */ } });
            }
        }

        // JSON numbers print like JavaScript.
        eq(Json.number(1e21), "1e+21", "1e21");
        eq(Json.number(0.1 + 0.2), "0.30000000000000004", "0.1+0.2");
        eq(Json.number(1.5e-7), "1.5e-7", "1.5e-7");
        eq(Json.stringify(Json.parse("{\"a\":[1,2.5,-0,1e3]}")), "{\"a\":[1,2.5,0,1000]}", "round trip");

        System.out.println(failures == 0 ? "ok" : failures + " failed");
        System.exit(failures == 0 ? 0 : 1);

    }
}
