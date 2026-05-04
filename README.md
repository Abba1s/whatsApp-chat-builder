# WhatsApp Chat Reconstructor

A Chrome extension that rebuilds exported WhatsApp chat text into a chat-style conversation view, with options to export the reconstructed result as HTML or PDF.

## What it does

- Loads a WhatsApp exported `.txt` chat file or pasted chat text.
- Detects common WhatsApp date formats automatically, with a manual override if needed.
- Reconstructs the conversation into an original-style thread preview.
- Lets you export the rebuilt chat as HTML or PDF.

## Usage

1. Open the extension popup from the browser toolbar.
2. Load your WhatsApp export by either:
   - choosing a `.txt` file with **Load chat file**, or
   - pasting the exported text into the input box.
3. If the date format is not detected correctly, pick the correct option from **Date format**.
4. Enter your name in **My name** if you want your messages to appear on the right side of the chat.
5. Click **Parse chat** to rebuild the conversation.
6. Review the preview and stats.
7. Use **Download HTML** or **Download PDF** to save the reconstructed chat.
8. Use **Clear** to reset the form and preview.

## Supported input

The parser is designed for exported WhatsApp text chats that use date-and-time message headers, including common Android and iPhone export styles.

It also recognizes several common attachment placeholders such as:

- media omitted
- image omitted
- video omitted
- audio omitted
- document omitted
- sticker omitted
- gif omitted
- voice message

## Notes

- The extension works from the popup UI; the background script and content script are intentionally unused in this version.
- If parsing fails, check that the export is plain text and matches WhatsApp's standard export format.

## Files

- `manifest.json` - extension metadata and popup entry point
- `index.html` - popup UI
- `popup.js` - parsing, preview, and export logic
- `background.js` - empty service worker placeholder
- `content.js` - unused placeholder content script
