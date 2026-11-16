import java.nio.file.*;
import java.util.*;
import zotlet.*;

/**
 * Unit checks of the parts the end-to-end tests cannot reach (the macOS picker's request/answer,
 * lsof parsing, JSON number formatting). Run by test/unit.test.js:
 *   java -cp java/build/lib/zotlet.jar java/test/UnitTest.java
 */
public class UnitTest {
    static int failures = 0;

    static void check(boolean ok, String what) {
        if (!ok) { failures++; System.out.println("FAIL " + what); }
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
        QuickPick.Model sm = new QuickPick.Model(Picker.nativeSpec(Json.obj("mode", "style", "style", "cell", "bookmarks", false), styles, null));
        check("cell".equals(sm.highlighted().get("id")), "the document's style is highlighted");
        sm.filter("nat");
        eq(sm.result(null, true), Json.obj("style", "nature", "bookmarks", true), "style answer");
        eq(Picker.mode(), System.getenv("ZOTLET_PICKER") == null ? "auto" : Picker.mode(), "picker mode");
        check("0.8.0".equals(Version.current()) || Version.current().length() > 0, "version is stamped: " + Version.current());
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

        // Locator rendering for the five bundled styles, and Nature affix RTF as one superscript run.
        Path root = Paths.get("").toAbsolutePath();
        check(Files.isDirectory(root.resolve("styles")), "unit tests run from the repository root");
        Home home = Home.at(root);
        Path tmp = Files.createTempDirectory("zotlet-unit");
        Citations citations = new Citations(home, tmp);
        Map<String, Object> watson = Json.map(Json.parse("{\"id\":\"w1953\",\"type\":\"article-journal\",\"title\":\"Molecular structure of nucleic acids\",\"author\":[{\"family\":\"Watson\",\"given\":\"J\"},{\"family\":\"Crick\",\"given\":\"F\"}],\"issued\":{\"date-parts\":[[1953]]}}"));
        Citations.Collection col = new Citations.Collection();
        col.put("w1953", watson);
        List<Object> located = new ArrayList<>();
        located.add(Json.obj("citationID", "c1", "citationItems", Json.arr(Json.obj("id", "w1953", "locator", "737", "label", "page")), "properties", Json.obj("noteIndex", 0L)));
        java.util.function.Function<String, String> textOf = (style) -> {
            try {
                return Json.jsString(Json.map(citations.render(home.styles.resolve(style), col, located, "text").get(1).get(0)).get("c1"));
            } catch (Exception e) { throw new RuntimeException(e); }
        };
        eq(textOf.apply("nature.csl"), "1, p. 737", "Nature in-text locator");
        eq(textOf.apply("cell.csl"), "1, p. 737", "Cell in-text locator");
        eq(textOf.apply("science.csl"), "(1, p. 737)", "Science in-text locator stays inside the parentheses");
        eq(textOf.apply("gb-t-7714-2015-numeric-bilingual.csl"), "[1]737", "GB/T numeric locator is a superscript page after the bracket");
        eq(textOf.apply("gb-t-7714-2015-author-date-bilingual.csl"), "（Watson and Crick，1953）737", "GB/T author-year locator follows the closing parenthesis");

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

        // LibreOffice is recognised from lsof output (macOS).
        String lsof = "p101\ncsoffice\nn127.0.0.1:50000->127.0.0.1:23116\np7\nczotlet\nn127.0.0.1:23116->127.0.0.1:50000\n";
        Integration.Owner owner = Integration.lsofClient(lsof, new Integration.Ends("127.0.0.1", 50000, "127.0.0.1", 23116));
        check(owner.pid == 101 && owner.command.equals("soffice"), "lsof owner");

        // JSON numbers print like JavaScript.
        eq(Json.number(1e21), "1e+21", "1e21");
        eq(Json.number(0.1 + 0.2), "0.30000000000000004", "0.1+0.2");
        eq(Json.number(1.5e-7), "1.5e-7", "1.5e-7");
        eq(Json.stringify(Json.parse("{\"a\":[1,2.5,-0,1e3]}")), "{\"a\":[1,2.5,0,1000]}", "round trip");

        System.out.println(failures == 0 ? "ok" : failures + " failed");
        System.exit(failures == 0 ? 0 : 1);

    }
}
