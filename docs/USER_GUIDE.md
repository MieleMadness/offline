# Getting started with Offline

The Windows preview reads one local Facebook ZIP at a time per profile. It requires the Microsoft Edge WebView2 Runtime. Keep your original download. You will need it when you reopen Offline.

1. Choose **Set up a profile** and enter a name. A nickname works. Profiles organize previews on this computer. They have no password protection.
2. Choose **Import for** and check the name on the button. Select an existing ZIP in the file picker. Keep the ZIP compressed.
3. Offline checks the inventory, then builds the preview. The counter measures ZIP entries in the current pass. A large file can take longer. **Cancel import** stops between entries and discards the result. Retry with **Import for**. A successful new import replaces that profile's previous preview.
4. In **My timeline**, filter posts by year or media references. **Messages** groups conversations and pages through up to 100 entries at a time. **Your data** lists recognized account and activity records. **Archive files** shows the original file inventory.
5. Press **Ctrl+K** to search the current section. Use **Esc** in the search box to clear the query. In a narrow window, use **Open navigation** to change sections or profiles.
6. Open **Source files and results** to search paths or show only files without preview records. **Show source paths** in Messages identifies the file for each message. Do not post these names publicly.
7. Choose **Add family member** to create a separate preview. Switch back using the profile selector. **Rename** changes the local label. **Remove** asks for confirmation and leaves your ZIP intact.

## If something is missing

- Check **Import limitations** and the [format and size limits](IMPORT_FORMATS.md). A readable file can contain an unrecognized layout. A mixed export can contain duplicate records.
- A failed import leaves the previous preview open. Check the file is a local ZIP and try another copy of the original download. Avoid editing the archive.
- If profile settings cannot be saved, changes may last only until you close Offline. Close other copies and reopen the application before retrying.
- If the app cannot start, check that the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) is installed. The preview installer does not install the runtime.
- Use synthetic examples when reporting problems. See the [privacy notice](PRIVACY.md).
