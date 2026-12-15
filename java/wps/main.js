// The zotlet tab in WPS Office (ribbon.xml): each button runs one command. wps.js talks to zotlet
// (127.0.0.1:23119, Zotero's HTTP citing protocol) and edits the document; a second click while a
// command runs is ignored there.
function onAddEditCitation() { return Zotlet.run('addEditCitation') }
function onAddEditBibliography() { return Zotlet.run('addEditBibliography') }
function onRefresh() { return Zotlet.run('refresh') }
function onDocumentPreferences() { return Zotlet.run('setDocPrefs') }
function onUnlinkCitations() { return Zotlet.run('removeCodes') }
