package zotlet;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Citeproc emits superscript as {@code \\super ...\\nosupersub{}}. LibreOffice's official Zotero
 * Integration inserts that RTF, then resets the paragraph style and re-applies CharEscapement on
 * the whole field. The ungrouped form (and the empty {@code {}} after {@code \\nosupersub}) can
 * leave mixed character runs when the citation contains spaces — typically a prefix/suffix — so
 * after a document reload and Refresh the last word is left at baseline. A single {@code {\\super
 * ...}} group, with ordinary spaces turned into RTF non-breaking spaces, keeps one typographic run.
 */
public final class Rtf {
    private static final Pattern SUPER = Pattern.compile("\\\\super ([\\s\\S]*?)\\\\nosupersub\\{\\}");
    private static final Pattern SUB = Pattern.compile("\\\\sub ([\\s\\S]*?)\\\\nosupersub\\{\\}");

    private Rtf() {}

    /** Rewrite citeproc vertical-align spans so the whole citation stays one formatted run. */
    public static String normalizeCitation(String rtf) {
        if (rtf == null || rtf.isEmpty() || !rtf.contains("\\nosupersub")) return rtf;
        return group(group(rtf, SUPER, "super"), SUB, "sub");
    }

    private static String group(String rtf, Pattern pattern, String cmd) {
        Matcher m = pattern.matcher(rtf);
        StringBuffer out = new StringBuffer();
        while (m.find()) {
            String body = m.group(1).replace(" ", "\\~");
            m.appendReplacement(out, Matcher.quoteReplacement("{\\" + cmd + " " + body + "}"));
        }
        m.appendTail(out);
        return out.toString();
    }
}
