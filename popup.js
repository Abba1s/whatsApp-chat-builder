const elements = {
  chatFile: document.getElementById("chatFile"),
  rawInput: document.getElementById("rawInput"),
  myName: document.getElementById("myName"),
  dateLocale: document.getElementById("dateLocale"),
  parseButton: document.getElementById("parseButton"),
  clearButton: document.getElementById("clearButton"),
  downloadButton: document.getElementById("downloadButton"),
  downloadPdfButton: document.getElementById("downloadPdfButton"),
  stats: document.getElementById("stats"),
  status: document.getElementById("status"),
  chatPreview: document.getElementById("chatPreview"),
};

const DATE_MODE_LABELS = {
  auto: "Auto-detect",
  dmy: "Day / Month / Year",
  mdy: "Month / Day / Year",
  ymd: "Year / Month / Day",
};

let lastParsedState = {
  messages: [],
  selectedName: "",
  dateMode: "auto",
};

elements.chatFile.addEventListener("change", async (event) => {
  const [file] = event.target.files || [];
  if (!file) {
    return;
  }

  const text = await file.text();
  elements.rawInput.value = text;
  setStatus(`Loaded ${file.name}`);
});

elements.parseButton.addEventListener("click", () => {
  const input = elements.rawInput.value.trim();
  if (!input) {
    setStatus("Add exported chat text first.", true);
    return;
  }

  const preferredDateMode = elements.dateLocale.value;
  const parsed = parseWhatsAppText(input, preferredDateMode);

  if (!parsed.messages.length) {
    setStatus("No messages were parsed. Check your export format.", true);
    return;
  }

  const inferredName = inferLikelyOwner(parsed.messages);
  const selectedName = elements.myName.value.trim() || inferredName;

  lastParsedState = {
    messages: parsed.messages,
    selectedName,
    dateMode: parsed.dateMode,
  };

  renderMessages(parsed.messages, selectedName);
  elements.stats.textContent = `${parsed.messages.length} messages across ${countUniqueDays(parsed.messages)} days. Date format: ${DATE_MODE_LABELS[parsed.dateMode] || parsed.dateMode}.`;
  setStatus(`Chat rebuilt successfully using ${DATE_MODE_LABELS[parsed.dateMode] || parsed.dateMode}.`);

  if (!elements.myName.value.trim() && inferredName) {
    elements.myName.value = inferredName;
  }
});

elements.clearButton.addEventListener("click", () => {
  elements.chatFile.value = "";
  elements.rawInput.value = "";
  elements.myName.value = "";
  elements.dateLocale.value = "auto";
  elements.stats.textContent = "";
  setStatus("Cleared input and preview.");
  lastParsedState = { messages: [], selectedName: "", dateMode: "auto" };
  elements.chatPreview.innerHTML = "";
});

elements.downloadButton.addEventListener("click", () => {
  if (!lastParsedState.messages.length) {
    setStatus("Parse a chat before downloading HTML.", true);
    return;
  }

  const html = buildStandaloneHtml(lastParsedState.messages, lastParsedState.selectedName, lastParsedState.dateMode);
  downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }), "reconstructed-whatsapp-chat.html", "Reconstructed chat HTML downloaded.");
});

elements.downloadPdfButton.addEventListener("click", () => {
  if (!lastParsedState.messages.length) {
    setStatus("Parse a chat before downloading PDF.", true);
    return;
  }

  const pdfBytes = buildPdfBytes(lastParsedState.messages, lastParsedState.selectedName, lastParsedState.dateMode);
  downloadBlob(new Blob([pdfBytes], { type: "application/pdf" }), "reconstructed-whatsapp-chat.pdf", "Reconstructed chat PDF downloaded.");
});

function setStatus(message, isError = false) {
  elements.status.textContent = message;
  elements.status.style.color = isError ? "#a33b2b" : "#245c49";
}

function downloadBlob(blob, filename, successMessage) {
  const url = URL.createObjectURL(blob);
  chrome.downloads.download(
    {
      url,
      filename,
      saveAs: true,
      conflictAction: "overwrite",
    },
    () => {
      URL.revokeObjectURL(url);
      if (chrome.runtime.lastError) {
        setStatus(`Download failed: ${chrome.runtime.lastError.message}`, true);
        return;
      }
      setStatus(successMessage);
    }
  );
}

function parseWhatsAppText(rawText, preferredDateMode) {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const dateMode = resolveDateMode(lines, preferredDateMode);
  const messages = [];
  let current = null;

  for (const line of lines) {
    const parsedLine = parseMessageStart(line, dateMode);
    if (parsedLine) {
      if (current) {
        messages.push(current);
      }
      current = parsedLine;
      continue;
    }

    if (current) {
      current.text += `\n${line}`;
      current = applyMessageClassification(current);
    }
  }

  if (current) {
    messages.push(current);
  }

  return { messages, dateMode };
}

function resolveDateMode(lines, preferredDateMode) {
  if (preferredDateMode && preferredDateMode !== "auto") {
    return preferredDateMode;
  }

  const scores = {
    dmy: 0,
    mdy: 0,
    ymd: 0,
  };

  for (const line of lines) {
    const header = extractHeaderParts(line);
    if (!header) {
      continue;
    }

    const parts = header.datePart.split(/[\/.-]/).map((value) => Number(value));
    if (parts.length !== 3 || parts.some((value) => Number.isNaN(value))) {
      continue;
    }

    const [first, second] = parts;
    if (first > 31) {
      scores.ymd += 3;
      continue;
    }

    if (first > 12 && second <= 12) {
      scores.dmy += 2;
      continue;
    }

    if (second > 12 && first <= 12) {
      scores.mdy += 2;
      continue;
    }
  }

  const ranked = Object.entries(scores).sort((left, right) => right[1] - left[1]);
  if (ranked[0] && ranked[0][1] > 0) {
    return ranked[0][0];
  }

  return guessLocaleDateMode();
}

function guessLocaleDateMode() {
  const locale = (new Intl.DateTimeFormat().resolvedOptions().locale || "").toLowerCase();
  if (locale.includes("us") || locale.includes("ph") || locale.includes("ca")) {
    return "mdy";
  }
  return "dmy";
}

function extractHeaderParts(line) {
  const androidMatch = line.match(
    /^(\d{1,4}[\/.-]\d{1,2}[\/.-]\d{1,4}),\s(\d{1,2}:\d{2}(?::\d{2})?\s?(?:AM|PM|am|pm)?)(?:\s)?[-–]\s(.*)$/
  );
  const iosMatch = line.match(
    /^\[(\d{1,4}[\/.-]\d{1,2}[\/.-]\d{1,4}),\s(\d{1,2}:\d{2}(?::\d{2})?\s?(?:AM|PM|am|pm)?)\]\s(.*)$/
  );

  const parts = androidMatch || iosMatch;
  if (!parts) {
    return null;
  }

  return {
    datePart: parts[1],
    timePart: parts[2],
    payload: parts[3],
  };
}

function parseMessageStart(line, dateMode) {
  const header = extractHeaderParts(line);
  if (!header) {
    return null;
  }

  const timestamp = parseDateTime(header.datePart, header.timePart, dateMode);
  const senderSplit = header.payload.match(/^([^:]+):\s([\s\S]*)$/);

  if (!senderSplit) {
    return applyMessageClassification({
      rawDate: header.datePart,
      rawTime: header.timePart,
      sender: "",
      text: header.payload,
      isSystem: true,
      kind: "system",
      timestamp,
    });
  }

  return applyMessageClassification({
    rawDate: header.datePart,
    rawTime: header.timePart,
    sender: senderSplit[1].trim(),
    text: senderSplit[2],
    isSystem: false,
    kind: "text",
    timestamp,
  });
}

function parseDateTime(datePart, timePart, dateMode) {
  const dateBits = datePart.split(/[\/.-]/).map((value) => Number(value));
  if (dateBits.length !== 3 || dateBits.some((value) => Number.isNaN(value))) {
    return null;
  }

  let year;
  let month;
  let day;

  if (dateMode === "ymd") {
    [year, month, day] = dateBits;
  } else if (dateMode === "mdy") {
    [month, day, year] = dateBits;
  } else {
    [day, month, year] = dateBits;
  }

  if (year < 100) {
    year += year > 70 ? 1900 : 2000;
  }

  const timeMatch = timePart.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s?(AM|PM|am|pm)?$/);
  if (!timeMatch) {
    return null;
  }

  let hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] || 0);
  const meridiem = (timeMatch[4] || "").toLowerCase();

  if (meridiem === "pm" && hour < 12) {
    hour += 12;
  }
  if (meridiem === "am" && hour === 12) {
    hour = 0;
  }

  return new Date(year, month - 1, day, hour, minute, second);
}

function applyMessageClassification(message) {
  const classification = classifyMessageText(message.text || "");
  return {
    ...message,
    ...classification,
  };
}

function classifyMessageText(text) {
  const trimmed = text.trim();
  const media = detectMediaPlaceholder(trimmed);
  if (media) {
    return {
      kind: "media",
      mediaLabel: media.label,
      mediaDetail: media.detail,
      displayText: media.displayText,
    };
  }

  return {
    kind: "text",
    displayText: trimmed,
  };
}

function detectMediaPlaceholder(text) {
  const cleaned = text.replace(/\u00a0/g, " ").trim();

  const directPatterns = [
    { regex: /^<media omitted>$/i, label: "Media", detail: "Media omitted" },
    { regex: /^<image omitted>$/i, label: "Image", detail: "Image omitted" },
    { regex: /^<video omitted>$/i, label: "Video", detail: "Video omitted" },
    { regex: /^<audio omitted>$/i, label: "Audio", detail: "Audio omitted" },
    { regex: /^<document omitted>$/i, label: "Document", detail: "Document omitted" },
    { regex: /^<sticker omitted>$/i, label: "Sticker", detail: "Sticker omitted" },
    { regex: /^<gif omitted>$/i, label: "GIF", detail: "GIF omitted" },
    { regex: /^<voice message>$/i, label: "Voice message", detail: "Voice note" },
    { regex: /^image omitted$/i, label: "Image", detail: "Image omitted" },
    { regex: /^video omitted$/i, label: "Video", detail: "Video omitted" },
    { regex: /^audio omitted$/i, label: "Audio", detail: "Audio omitted" },
    { regex: /^document omitted$/i, label: "Document", detail: "Document omitted" },
    { regex: /^sticker omitted$/i, label: "Sticker", detail: "Sticker omitted" },
    { regex: /^gif omitted$/i, label: "GIF", detail: "GIF omitted" },
    { regex: /^voice message$/i, label: "Voice message", detail: "Voice note" },
    { regex: /^photo omitted$/i, label: "Photo", detail: "Photo omitted" },
  ];

  for (const pattern of directPatterns) {
    if (pattern.regex.test(cleaned)) {
      return {
        label: pattern.label,
        detail: pattern.detail,
        displayText: `Attachment not included in export: ${pattern.detail}.`,
      };
    }
  }

  const attachmentMatch = cleaned.match(/^<attached:\s*([a-z ]+?)(?:\s+omitted)?\s*>$/i);
  if (attachmentMatch) {
    const attachmentType = attachmentMatch[1].trim();
    const label = capitalizeWords(attachmentType);
    return {
      label,
      detail: `${label} attachment`,
      displayText: `Attachment not included in export: ${label} attachment.`,
    };
  }

  return null;
}

function capitalizeWords(value) {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

function inferLikelyOwner(messages) {
  const senderCount = new Map();
  for (const message of messages) {
    if (message.isSystem || !message.sender) {
      continue;
    }
    senderCount.set(message.sender, (senderCount.get(message.sender) || 0) + 1);
  }

  let likelyOwner = "";
  let maxCount = -1;
  for (const [sender, count] of senderCount.entries()) {
    if (count > maxCount) {
      likelyOwner = sender;
      maxCount = count;
    }
  }

  return likelyOwner;
}

function countUniqueDays(messages) {
  const keys = new Set(messages.map((message) => getDayKey(message)));
  return keys.size;
}

function getDayKey(message) {
  if (message.timestamp) {
    const year = message.timestamp.getFullYear();
    const month = String(message.timestamp.getMonth() + 1).padStart(2, "0");
    const day = String(message.timestamp.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  return `raw-${message.rawDate}`;
}

function renderMessages(messages, selectedName) {
  elements.chatPreview.innerHTML = "";
  let lastDay = "";

  for (const message of messages) {
    const dayKey = getDayKey(message);
    if (dayKey !== lastDay) {
      lastDay = dayKey;
      const divider = document.createElement("div");
      divider.className = "day-divider";
      divider.textContent = formatDayLabel(message);
      elements.chatPreview.appendChild(divider);
    }

    elements.chatPreview.appendChild(createMessageElement(message, selectedName));
  }
}

function createMessageElement(message, selectedName) {
  const block = document.createElement("article");
  block.className = "msg";

  if (message.isSystem) {
    block.classList.add("system");
  } else if (message.kind === "media") {
    block.classList.add("media");
    if (selectedName && message.sender === selectedName) {
      block.classList.add("outgoing");
    } else {
      block.classList.add("incoming");
    }
  } else if (selectedName && message.sender === selectedName) {
    block.classList.add("outgoing");
  } else {
    block.classList.add("incoming");
  }

  if (!message.isSystem && !(selectedName && message.sender === selectedName)) {
    const sender = document.createElement("div");
    sender.className = "sender";
    sender.textContent = message.sender;
    block.appendChild(sender);
  }

  if (message.kind === "media") {
    const chip = document.createElement("div");
    chip.className = "media-chip";
    chip.textContent = message.mediaLabel;
    block.appendChild(chip);

    const attachment = document.createElement("div");
    attachment.className = "attachment";

    const attachmentTitle = document.createElement("div");
    attachmentTitle.className = "attachment-title";
    attachmentTitle.textContent = message.mediaLabel;
    attachment.appendChild(attachmentTitle);

    const attachmentSubtitle = document.createElement("div");
    attachmentSubtitle.className = "attachment-subtitle";
    attachmentSubtitle.textContent = message.mediaDetail || message.displayText || "Attachment not included in export.";
    attachment.appendChild(attachmentSubtitle);

    block.appendChild(attachment);
  } else {
    const text = document.createElement("div");
    text.className = "text";
    text.textContent = message.displayText || message.text;
    block.appendChild(text);
  }

  if (!message.isSystem) {
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = formatClock(message);
    block.appendChild(meta);
  }

  return block;
}

function formatDayLabel(message) {
  if (!message.timestamp) {
    return message.rawDate;
  }

  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(message.timestamp);
}

function formatClock(message) {
  if (!message.timestamp) {
    return message.rawTime;
  }

  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(message.timestamp);
}

function buildStandaloneHtml(messages, selectedName, dateMode) {
  const escapedName = escapeHtml(selectedName || "");
  const rows = [];
  let lastDay = "";

  for (const message of messages) {
    const dayKey = getDayKey(message);
    if (dayKey !== lastDay) {
      lastDay = dayKey;
      rows.push(`<div class="day-divider">${escapeHtml(formatDayLabel(message))}</div>`);
    }

    rows.push(renderStandaloneMessage(message, selectedName));
  }

  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Reconstructed WhatsApp Chat</title>
    <style>
      body {
        margin: 0;
        font-family: "Trebuchet MS", "Verdana", sans-serif;
        color: #17352a;
        background:
          radial-gradient(circle at 20% 15%, #fff8df 0, transparent 36%),
          radial-gradient(circle at 82% 12%, #dcf8c6 0, transparent 34%),
          linear-gradient(135deg, #f4efe6, #e6f5ec);
      }
      .wrap {
        max-width: 900px;
        margin: 0 auto;
        padding: 18px;
      }
      .title {
        margin: 0 0 8px;
      }
      .subtitle {
        margin: 0 0 14px;
        color: #49665a;
        font-size: 14px;
      }
      .chat {
        display: grid;
        gap: 9px;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.68);
        padding: 12px;
      }
      .day-divider {
        justify-self: center;
        background: #e9f6ef;
        border: 1px solid red; /* Debug border */
        border-radius: 999px;
        font-size: 11px;
        padding: 4px 10px;
        color: #27584a;
      }
      .msg {
        max-width: 82%;
        border-radius: 10px;
        padding: 8px 8px;
        border: 2px solid red; /* Debug border */
        display: grid;
        gap: 4px;
      }
      .incoming {
        background: #ffffff;
        justify-self: start;
      }
      .outgoing {
        background: #d9fdd3;
        justify-self: end;
      }
      .system {
        justify-self: center;
        max-width: 92%;
        background: #fff0d0;
        text-align: center;
      }
      .sender {
        font-size: 11px;
        color: #0f6b4c;
        font-weight: 700;
      }
      .text {
        white-space: pre-wrap;
        word-break: break-word;
        font-size: 13px;
        line-height: 1.35;
      }
      .meta {
        font-size: 10px;
        color: #5a776b;
        justify-self: end;
      }
      .media-chip {
        justify-self: start;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: 700;
        color: #0f6b4c;
        background: #eef9f2;
        border: 1px solid red; /* Debug border */
        border-radius: 999px;
        padding: 3px 8px;
      }
      .attachment {
        display: grid;
        gap: 4px;
        padding: 8px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.7);
        border: 1px dashed rgba(23, 53, 42, 0.15);
      }
      .attachment-title {
        font-size: 13px;
        font-weight: 700;
      }
      .attachment-subtitle {
        font-size: 11px;
        color: #46645a;
      }
    </style>
  </head>
  <body>
    <main class="wrap">
      <h1 class="title">Reconstructed WhatsApp Chat</h1>
      <p class="subtitle">Outgoing participant: ${escapedName || "Not set"} | Date format: ${DATE_MODE_LABELS[dateMode] || dateMode}</p>
      <section class="chat">${rows.join("")}</section>
    </main>
  </body>
</html>`;
}

function renderStandaloneMessage(message, selectedName) {
  const typeClass = message.isSystem
    ? "system"
    : selectedName && message.sender === selectedName
    ? "outgoing"
    : "incoming";

  let html = `<article class="msg ${typeClass}">`;

  if (!message.isSystem && !(selectedName && message.sender === selectedName)) {
    html += `<div class="sender">${escapeHtml(message.sender)}</div>`;
  }

  if (message.kind === "media") {
    html += `<div class="media-chip">${escapeHtml(message.mediaLabel)}</div>`;
    html += `<div class="attachment"><div class="attachment-title">${escapeHtml(message.mediaLabel)}</div><div class="attachment-subtitle">${escapeHtml(message.mediaDetail || message.displayText || "Attachment not included in export.")}</div></div>`;
  } else {
    html += `<div class="text">${escapeHtml(message.displayText || message.text).replace(/\n/g, "<br>")}</div>`;
  }

  if (!message.isSystem) {
    html += `<div class="meta">${escapeHtml(formatClock(message))}</div>`;
  }

  html += `</article>`;
  return html;
}

function buildPdfBytes(messages, selectedName, dateMode) {
  const pages = paginatePdfMessages(messages, selectedName);
  const encoder = new TextEncoder();
  const objects = [];

  objects[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objects[2] = `<< /Type /Pages /Kids [${pages
    .map((_, index) => `${4 + index * 2} 0 R`)
    .join(" ")}] /Count ${pages.length} >>`;
  objects[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`;

  pages.forEach((page, index) => {
    const pageObjectNumber = 4 + index * 2;
    const contentObjectNumber = pageObjectNumber + 1;
    objects[pageObjectNumber] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjectNumber} 0 R >>`;
    objects[contentObjectNumber] = buildPdfContentStream(page, index === 0, selectedName, dateMode, encoder);
  });

  const chunks = [];
  const offsets = [0];
  let currentLength = 0;

  function pushString(value) {
    const bytes = encoder.encode(value);
    chunks.push(bytes);
    currentLength += bytes.length;
  }

  pushString(`%PDF-1.4\n%WhatsApp Chat Reconstructor\n`);

  for (let i = 1; i < objects.length; i += 1) {
    const objectBody = objects[i];
    if (!objectBody) {
      continue;
    }

    offsets[i] = currentLength;
    pushString(`${i} 0 obj\n${objectBody}\nendobj\n`);
  }

  const xrefStart = currentLength;
  const totalObjects = objects.length - 1;
  pushString(`xref\n0 ${totalObjects + 1}\n`);
  pushString(`0000000000 65535 f \n`);

  for (let i = 1; i <= totalObjects; i += 1) {
    const offset = offsets[i] || 0;
    pushString(`${String(offset).padStart(10, "0")} 00000 n \n`);
  }

  pushString(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`);
  return concatUint8Arrays(chunks, currentLength);
}

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const PAGE_MARGIN = 36;
const PAGE_CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;
const PAGE_TOP = PAGE_HEIGHT - PAGE_MARGIN;
const FONT_SIZE_BODY = 10.5;
const FONT_SIZE_META = 8.5;
const FONT_SIZE_SENDER = 9.5;
const MESSAGE_GAP = 12;
const BUBBLE_PADDING_X = 10;
const BUBBLE_PADDING_TOP = 11;
const BUBBLE_PADDING_BOTTOM = 9;
const BUBBLE_RADIUS = 10;

function paginatePdfMessages(messages, selectedName) {
  const items = [];
  let lastDay = "";

  for (const message of messages) {
    const dayKey = getDayKey(message);
    if (dayKey !== lastDay) {
      lastDay = dayKey;
      items.push({ type: "day", label: formatDayLabel(message) });
    }

    items.push({ type: "message", message, selectedName });
  }

  const pages = [];
  let currentPage = createPdfPage();

  for (const item of items) {
    const height = estimatePdfItemHeight(item);
    if (currentPage.cursorY - height < PAGE_MARGIN) {
      pages.push(currentPage);
      currentPage = createPdfPage();
    }

    currentPage.items.push(item);
    currentPage.cursorY -= height + MESSAGE_GAP;
  }

  pages.push(currentPage);
  return pages;
}

function createPdfPage() {
  return {
    items: [],
    cursorY: PAGE_TOP,
  };
}

function estimatePdfItemHeight(item) {
  if (item.type === "day") {
    return 20;
  }

  const message = item.message;
  const selectedName = item.selectedName;
  const isOutgoing = !message.isSystem && selectedName && message.sender === selectedName;
  const blockWidth = message.isSystem ? PAGE_CONTENT_WIDTH * 0.92 : Math.min(PAGE_CONTENT_WIDTH * 0.82, 350);
  const innerWidth = blockWidth - BUBBLE_PADDING_X * 2;
  let height = BUBBLE_PADDING_TOP + BUBBLE_PADDING_BOTTOM;

  if (!message.isSystem && !isOutgoing) {
    height += 12;
  }

  if (message.kind === "media") {
    const mediaDetailLines = wrapPdfText(
      message.mediaDetail || message.displayText || "Attachment not included in export.",
      innerWidth,
      FONT_SIZE_BODY
    );
    height += 12;
    height += mediaDetailLines.length * 14;
  } else {
    const wrappedLines = wrapPdfText(message.displayText || message.text || "", innerWidth, FONT_SIZE_BODY);
    height += wrappedLines.length * 14;
  }

  if (!message.isSystem) {
    height += 12;
  }

  return Math.max(32, height);
}

function buildPdfContentStream(page, includeHeader, selectedName, dateMode, encoder) {
  const commands = [];
  let cursorY = PAGE_TOP;

  if (includeHeader) {
    commands.push(`BT /F1 16 Tf 0 0 0 rg 1 0 0 1 ${PAGE_MARGIN} ${cursorY} Tm (${escapePdfText("Reconstructed WhatsApp Chat")}) Tj ET`);
    cursorY -= 22;
    commands.push(`BT /F1 ${FONT_SIZE_META} Tf 0.28 0.4 0.34 rg 1 0 0 1 ${PAGE_MARGIN} ${cursorY} Tm (${escapePdfText(`Outgoing participant: ${selectedName || "Not set"} | Date format: ${DATE_MODE_LABELS[dateMode] || dateMode}`)}) Tj ET`);
    cursorY -= 26;
  }

  for (const item of page.items) {
    const height = estimatePdfItemHeight(item);
    cursorY -= height;

    if (item.type === "day") {
      drawPdfLabel(commands, PAGE_MARGIN + (PAGE_CONTENT_WIDTH / 2) - 90, cursorY + 3, 180, 18, item.label);
      cursorY -= MESSAGE_GAP;
      continue;
    }

    const message = item.message;
    const selected = item.selectedName;
    const isOutgoing = !message.isSystem && selected && message.sender === selected;
    const isSystem = message.isSystem;
    const blockWidth = isSystem ? PAGE_CONTENT_WIDTH * 0.92 : Math.min(PAGE_CONTENT_WIDTH * 0.82, 350);
    const x = isSystem ? PAGE_MARGIN + (PAGE_CONTENT_WIDTH - blockWidth) / 2 : isOutgoing ? PAGE_WIDTH - PAGE_MARGIN - blockWidth : PAGE_MARGIN;
    const blockHeight = height;
    const background = isSystem ? [0.98, 0.94, 0.82] : isOutgoing ? [0.85, 0.99, 0.83] : [1, 1, 1];

    drawPdfRoundedRect(commands, x, cursorY + 2, blockWidth, blockHeight, BUBBLE_RADIUS, background);

    let textY = cursorY + blockHeight - BUBBLE_PADDING_TOP - 2;
    const innerX = x + BUBBLE_PADDING_X;

    if (!isSystem && !isOutgoing) {
      commands.push(`BT /F1 ${FONT_SIZE_SENDER} Tf 0.05 0.42 0.3 rg 1 0 0 1 ${innerX} ${textY} Tm (${escapePdfText(message.sender)}) Tj ET`);
      textY -= 12;
    }

    if (message.kind === "media") {
      commands.push(`BT /F1 ${FONT_SIZE_META} Tf 0.05 0.42 0.3 rg 1 0 0 1 ${innerX} ${textY} Tm (${escapePdfText(message.mediaLabel)}) Tj ET`);
      textY -= 12;
      const mediaLines = wrapPdfText(
        message.mediaDetail || message.displayText || "Attachment not included in export.",
        blockWidth - BUBBLE_PADDING_X * 2,
        FONT_SIZE_BODY
      );
      for (const line of mediaLines) {
        commands.push(`BT /F1 ${FONT_SIZE_BODY} Tf 0.15 0.26 0.22 rg 1 0 0 1 ${innerX} ${textY} Tm (${escapePdfText(line)}) Tj ET`);
        textY -= 14;
      }
    } else {
      const wrapped = wrapPdfText(message.displayText || message.text || "", blockWidth - BUBBLE_PADDING_X * 2, FONT_SIZE_BODY);
      for (const line of wrapped) {
        commands.push(`BT /F1 ${FONT_SIZE_BODY} Tf 0 0 0 rg 1 0 0 1 ${innerX} ${textY} Tm (${escapePdfText(line)}) Tj ET`);
        textY -= 14;
      }
    }

    if (!isSystem) {
      commands.push(`BT /F1 ${FONT_SIZE_META} Tf 0.35 0.48 0.42 rg 1 0 0 1 ${x + blockWidth - BUBBLE_PADDING_X - 28} ${cursorY + BUBBLE_PADDING_BOTTOM - 1} Tm (${escapePdfText(formatClock(message))}) Tj ET`);
    }

    cursorY -= MESSAGE_GAP;
  }

  const content = commands.join("\n");
  const bytes = encoder.encode(content);
  return `<< /Length ${bytes.length} >>\nstream\n${content}\nendstream`;
}

function drawPdfRoundedRect(commands, x, y, width, height, radius, fillColor) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  const k = 0.552284749831;
  const c = r * k;
  const left = x;
  const right = x + width;
  const bottom = y;
  const top = y + height;

  commands.push(`${fillColor[0]} ${fillColor[1]} ${fillColor[2]} rg`);

  if (r === 0) {
    commands.push(`${left.toFixed(2)} ${bottom.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re f`);
    return;
  }

  commands.push(
    `${(left + r).toFixed(2)} ${bottom.toFixed(2)} m ` +
      `${(right - r).toFixed(2)} ${bottom.toFixed(2)} l ` +
      `${(right - r + c).toFixed(2)} ${bottom.toFixed(2)} ${right.toFixed(2)} ${(bottom + r - c).toFixed(2)} ${right.toFixed(2)} ${(bottom + r).toFixed(2)} c ` +
      `${right.toFixed(2)} ${(top - r).toFixed(2)} l ` +
      `${right.toFixed(2)} ${(top - r + c).toFixed(2)} ${(right - r + c).toFixed(2)} ${top.toFixed(2)} ${(right - r).toFixed(2)} ${top.toFixed(2)} c ` +
      `${(left + r).toFixed(2)} ${top.toFixed(2)} l ` +
      `${(left + r - c).toFixed(2)} ${top.toFixed(2)} ${left.toFixed(2)} ${(top - r + c).toFixed(2)} ${left.toFixed(2)} ${(top - r).toFixed(2)} c ` +
      `${left.toFixed(2)} ${(bottom + r).toFixed(2)} l ` +
      `${left.toFixed(2)} ${(bottom + r - c).toFixed(2)} ${(left + r - c).toFixed(2)} ${bottom.toFixed(2)} ${(left + r).toFixed(2)} ${bottom.toFixed(2)} c h f`
  );
}

function drawPdfLabel(commands, x, y, width, height, label) {
  drawPdfRoundedRect(commands, x, y, width, height, height / 2, [0.91, 0.96, 0.93]);
  commands.push(`BT /F1 ${FONT_SIZE_META} Tf 0.15 0.33 0.25 rg 1 0 0 1 ${(x + 14).toFixed(2)} ${(y + 6).toFixed(2)} Tm (${escapePdfText(label)}) Tj ET`);
}

function wrapPdfText(text, maxWidth, fontSize) {
  const maxChars = Math.max(18, Math.floor(maxWidth / (fontSize * 0.52)));
  const paragraphs = String(text).split(/\n/);
  const lines = [];

  for (const paragraph of paragraphs) {
    if (!paragraph) {
      lines.push("");
      continue;
    }

    const words = paragraph.split(/\s+/);
    let current = "";

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length > maxChars && current) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }

    if (current) {
      lines.push(current);
    }
  }

  return lines.length ? lines : [""];
}

function escapePdfText(text) {
  return String(text)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function concatUint8Arrays(chunks, totalLength) {
  const output = new Uint8Array(totalLength);
  let offset = 0;

  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }

  return output;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
