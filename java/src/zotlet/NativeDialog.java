package zotlet;

import java.awt.Desktop;
import java.awt.FileDialog;
import java.awt.Frame;
import java.awt.GraphicsEnvironment;
import java.awt.HeadlessException;
import java.awt.Window;
import java.awt.event.WindowAdapter;
import java.awt.event.WindowEvent;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;
import javax.swing.SwingUtilities;

/**
 * Native file chooser and "open with the default PDF reader", both in this process.
 * A headless session (no screen) cannot show either; the caller gets a plain error instead of a hang.
 * Tests set ZOTLET_CHOOSE_FILE to a text file whose first line is a path, {@code cancel}, or {@code error}.
 */
public final class NativeDialog {
    private NativeDialog() {}

    static final String NO_DESKTOP = "No desktop is available, so zotlet cannot show a file chooser. Start zotlet in a normal desktop session, then try again.";

    private static final Object DIALOG_LOCK = new Object();

    static boolean noDesktop() {
        if ("1".equals(System.getProperty("zotlet.headless"))) return true;
        try { return GraphicsEnvironment.isHeadless(); }
        catch (Throwable e) { return true; }
    }

    /** @return the absolute path, or null when the user cancels */
    public static String choosePdf(String title) throws IOException {
        String hook = System.getenv("ZOTLET_CHOOSE_FILE");
        if (hook != null && !hook.isEmpty()) return chooseFromHook(hook);
        if (noDesktop()) throw new UserError(NO_DESKTOP);
        String label = title == null || title.trim().isEmpty() ? "Choose a PDF" : title.trim();
        if (label.length() > 180) label = label.substring(0, 180);
        synchronized (DIALOG_LOCK) {
            try { return showDialog(label); }
            catch (HeadlessException e) { throw new UserError(NO_DESKTOP); }
            catch (UserError e) { throw e; }
            catch (Exception e) {
                String message = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                throw new UserError("The file chooser could not be opened (" + message + ").");
            }
        }
    }

    /** First line of the hook file: a path, {@code cancel}, or {@code error} (the no-desktop message). */
    static String chooseFromHook(String hook) throws IOException {
        String text;
        try { text = new String(Files.readAllBytes(Path.of(hook)), StandardCharsets.UTF_8); }
        catch (IOException e) { throw new UserError("The file chooser is not available (" + e.getMessage() + ")."); }
        int nl = text.indexOf('\n');
        if (nl >= 0) text = text.substring(0, nl);
        if (text.endsWith("\r")) text = text.substring(0, text.length() - 1);
        text = text.trim();
        if (text.isEmpty() || text.equals("cancel")) return null;
        if (text.equals("error")) throw new UserError(NO_DESKTOP);
        return text;
    }

    /**
     * A tiny always-on-top utility frame that owns the file chooser. With no owner the native dialog
     * often opens behind the browser; raising this frame first, then the dialog, brings the chooser forward.
     * Tests inspect the frame without showing a dialog.
     */
    public static Frame chooserOwner() {
        Frame owner = new Frame("zotlet");
        owner.setUndecorated(true);
        owner.setType(Window.Type.UTILITY);
        owner.setAlwaysOnTop(true);
        owner.setAutoRequestFocus(true);
        owner.setFocusableWindowState(true);
        owner.setSize(1, 1);
        owner.setLocationRelativeTo(null);
        return owner;
    }

    /** Show the owner in front and give it focus, so the dialog that follows is not buried. */
    public static void raiseChooser(Frame owner) {
        owner.setAlwaysOnTop(true);
        owner.setVisible(true);
        owner.toFront();
        owner.requestFocus();
    }

    private static String showDialog(String title) throws Exception {
        String[] chosen = new String[1];
        Runnable show = () -> {
            Frame owner = null;
            FileDialog dialog = null;
            try {
                try {
                    if (Desktop.isDesktopSupported()) {
                        Desktop desktop = Desktop.getDesktop();
                        if (desktop.isSupported(Desktop.Action.APP_REQUEST_FOREGROUND)) desktop.requestForeground(true);
                    }
                } catch (Exception e) { /* the dialog still opens */ }
                owner = chooserOwner();
                raiseChooser(owner);
                dialog = new FileDialog(owner, title, FileDialog.LOAD);
                dialog.setAlwaysOnTop(true);
                dialog.setFilenameFilter((dir, name) -> name.toLowerCase(Locale.ROOT).endsWith(".pdf"));
                if (Picker.WINDOWS) dialog.setFile("*.pdf");
                dialog.setLocationRelativeTo(null);
                FileDialog opened = dialog;
                Frame raised = owner;
                dialog.addWindowListener(new WindowAdapter() {
                    @Override public void windowOpened(WindowEvent e) {
                        opened.setAlwaysOnTop(true);
                        opened.toFront();
                        opened.requestFocus();
                        raised.toFront();
                    }
                });
                dialog.setVisible(true);
                if (dialog.getFile() != null) chosen[0] = new java.io.File(dialog.getDirectory(), dialog.getFile()).getAbsolutePath();
            } finally {
                if (dialog != null) dialog.dispose();
                if (owner != null) owner.dispose();
            }
        };
        if (SwingUtilities.isEventDispatchThread()) show.run();
        else SwingUtilities.invokeAndWait(show);
        return chosen[0];
    }

    /** Open with the OS default PDF reader. Tests with ZOTLET_OPEN_LOG=stdout only record the path. */
    public static void openPdf(Path path) throws IOException {
        if ("stdout".equals(System.getenv("ZOTLET_OPEN_LOG"))) {
            System.out.println("open-pdf: " + path.toAbsolutePath());
            System.out.flush();
            return;
        }
        if (noDesktop()) throw new UserError("No desktop is available, so this PDF cannot be opened from zotlet. The file is at " + path.toAbsolutePath());
        try {
            if (Desktop.isDesktopSupported()) {
                Desktop desktop = Desktop.getDesktop();
                if (desktop.isSupported(Desktop.Action.OPEN)) {
                    desktop.open(path.toFile());
                    return;
                }
            }
        } catch (HeadlessException e) {
            throw new UserError("No desktop is available, so this PDF cannot be opened from zotlet. The file is at " + path.toAbsolutePath());
        } catch (Exception e) {
            /* try the platform opener below */
        }
        String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
        ProcessBuilder pb = os.contains("mac") ? new ProcessBuilder("open", path.toString())
            : os.contains("win") ? new ProcessBuilder("cmd", "/c", "start", "", path.toString())
            : new ProcessBuilder("xdg-open", path.toString());
        pb.redirectOutput(ProcessBuilder.Redirect.DISCARD);
        pb.redirectError(ProcessBuilder.Redirect.DISCARD);
        pb.start();
    }
}
