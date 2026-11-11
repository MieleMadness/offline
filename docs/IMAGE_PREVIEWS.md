# Image search result previews

v0.8.1 adds Open image to indexed image search results. The preview displays the original image from its ZIP, with its source member path and an explicitly labeled AI description.

If the image archive was attached during the current session, it is reused. Otherwise, select the original ZIP when opening the first preview. The selected ZIP must match the saved index's source hash. A moved or renamed identical ZIP works. A changed ZIP requires rebuilding its index.

## Safety and privacy

The native reader verifies the source ZIP before and after reading the member. Both the saved member index and its path must match. The same read limits, safe-path rules, JPEG/PNG signature checks and maximum dimensions used for indexing also apply to previews.

Images are read into memory and passed to the view as a typed image data URL. Members are not extracted. Exported HTML and SVG are not rendered. Raw preview images and the selected absolute ZIP path are not added to the saved workspace. Closing or locking removes the preview from the interface. A native read already in progress can finish after closing.

The original ZIP retains its Windows file permissions. Workspace encryption protects the saved records, captions and vectors. To view original pixels, the source ZIP must remain available.

## Interaction and scope

Escape or Close image closes the dialog and restores focus to the result button. The native modal dialog contains keyboard focus while open. A wrong or missing ZIP gives a retry action to choose the original archive.

Previews currently support indexed JPEG/PNG search results up to 4 MiB and 25 megapixels. Inline timeline media, video, galleries and opening text-search records in context remain follow-ups. AI descriptions may be inaccurate.

## Verification

Local Windows acceptance opens an encrypted image index created by v0.7.0, rejects a different ZIP, verifies the displayed image's actual center pixel is blue, tests Escape and focus restoration, reuses the verified attachment, and locks the workspace.

Synthetic Rust tests verify the preview returns the exact original PNG bytes and rejects a different source hash, a mismatched member path and an unsafe member. All data is generated test content.
