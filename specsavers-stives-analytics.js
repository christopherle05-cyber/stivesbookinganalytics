const { chromium } = require("playwright");
const createCsvWriter = require("csv-writer").createObjectCsvWriter;
const dayjs = require("dayjs");
const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");

const BOOKING_URL = "https://www.specsavers.com.au/book/stives/appointment-type";
const REPORT_DAYS = Number(process.env.REPORT_DAYS || 14);
const INTERVAL_MINUTES = 20;
const START_TIME = "09:10";
const DEFAULT_CLOSE_TIME = "17:30";
const SUNDAY_CLOSE_TIME = "14:00";
const REPORT_DIR = path.join(process.cwd(), "reports");

function ensureReportDir() {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
}

function normaliseTime(t) {
  return String(t).replace(/\s+/g, " ").trim().toUpperCase();
}

function formatDateHuman(date) {
  return dayjs(date).format("ddd D MMM YYYY");
}

function buildExpectedSlots(date) {
  const dayName = dayjs(date).format("dddd");
  const closeTime = dayName === "Sunday" ? SUNDAY_CLOSE_TIME : DEFAULT_CLOSE_TIME;
  const slots = [];
  let current = dayjs(`${date} ${START_TIME}`);
  const close = dayjs(`${date} ${closeTime}`);

  while (current.isBefore(close)) {
    slots.push(current.format("h:mm A"));
    current = current.add(INTERVAL_MINUTES, "minute");
  }

  return slots;
}

function classifySession(time) {
  const hour = Number(time.split(":")[0]);
  const isPm = time.includes("PM");
  const hour24 = isPm && hour !== 12 ? hour + 12 : hour;
  if (hour24 < 12) return "Morning";
  if (hour24 < 15) return "Early afternoon";
  return "Late afternoon";
}

async function clickLikelyAppointmentType(page) {
  const candidates = [
    /eye test/i,
    /standard eye test/i,
    /book an eye test/i,
    /adult eye test/i,
    /continue/i,
  ];

  for (const pattern of candidates) {
    const locator = page.getByRole("button", { name: pattern }).first();
    if (await locator.count().catch(() => 0)) {
      await locator.click().catch(() => null);
      await page.waitForLoadState("networkidle").catch(() => null);
      await page.waitForTimeout(800);
      return true;
    }
  }

  for (const pattern of candidates) {
    const locator = page.getByText(pattern).first();
    if (await locator.count().catch(() => 0)) {
      await locator.click().catch(() => null);
      await page.waitForLoadState("networkidle").catch(() => null);
      await page.waitForTimeout(800);
      return true;
    }
  }

  return false;
}

async function openDate(page, date) {
  const d = dayjs(date);
  const labels = [
    d.format("D MMMM YYYY"),
    d.format("D MMM YYYY"),
    d.format("dddd D MMMM"),
    d.format("D"),
  ];

  for (const label of labels) {
    const button = page.getByRole("button", { name: new RegExp(`(^|\\s)${label}(\\s|$)`, "i") }).first();
    if (await button.count().catch(() => 0)) {
      await button.click().catch(() => null);
      await page.waitForTimeout(1000);
      return true;
    }
  }

  const textDate = page.getByText(d.format("D")).first();
  if (await textDate.count().catch(() => 0)) {
    await textDate.click().catch(() => null);
    await page.waitForTimeout(1000);
    return true;
  }

  return false;
}

async function extractVisibleTimes(page) {
  const text = await page.locator("body").innerText({ timeout: 10000 });
  const matches = text.match(/\b([1-9]|1[0-2]):[0-5][0-9]\s?(AM|PM)\b/gi) || [];
  return [...new Set(matches.map(normaliseTime))];
}

async function collectAvailability() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
  page.setDefaultTimeout(15000);

  await page.goto(BOOKING_URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);

  await clickLikelyAppointmentType(page);

  const rows = [];
  const rawDays = [];

  for (let i = 0; i < REPORT_DAYS; i++) {
    const date = dayjs().add(i, "day").format("YYYY-MM-DD");
    const dayName = dayjs(date).format("dddd");
    const expected = buildExpectedSlots(date);

    await openDate(page, date);
    const availableTimes = await extractVisibleTimes(page);

    const availableSet = new Set(availableTimes);
    let available = 0;

    for (const slot of expected) {
      const status = availableSet.has(slot) ? "Available" : "Booked / unavailable";
      if (status === "Available") available += 1;

      rows.push({
        date,
        day: dayName,
        time: slot,
        session: classifySession(slot),
        status,
      });
    }

    rawDays.push({
      date,
      day: dayName,
      expectedSlots: expected.length,
      availableSlots: available,
      bookedOrUnavailableSlots: expected.length - available,
      utilisationPercent: expected.length ? Math.round(((expected.length - available) / expected.length) * 1000) / 10 : 0,
      visibleTimesDetected: availableTimes,
    });
  }

  await browser.close();
  return { rows, rawDays };
}

function summarise(rows) {
  const byDate = {};
  const bySession = {};

  for (const row of rows) {
    byDate[row.date] ??= { date: row.date, day: row.day, total: 0, available: 0, unavailable: 0 };
    byDate[row.date].total += 1;
    if (row.status === "Available") byDate[row.date].available += 1;
    else byDate[row.date].unavailable += 1;

    const key = `${row.date}|${row.session}`;
    bySession[key] ??= { date: row.date, day: row.day, session: row.session, total: 0, available: 0, unavailable: 0 };
    bySession[key].total += 1;
    if (row.status === "Available") bySession[key].available += 1;
    else bySession[key].unavailable += 1;
  }

  const daily = Object.values(byDate).map(d => ({
    ...d,
    utilisationPercent: d.total ? Math.round((d.unavailable / d.total) * 1000) / 10 : 0,
  }));

  const session = Object.values(bySession).map(s => ({
    ...s,
    utilisationPercent: s.total ? Math.round((s.unavailable / s.total) * 1000) / 10 : 0,
  }));

  const totals = daily.reduce((acc, d) => {
    acc.total += d.total;
    acc.available += d.available;
    acc.unavailable += d.unavailable;
    return acc;
  }, { total: 0, available: 0, unavailable: 0 });
  totals.utilisationPercent = totals.total ? Math.round((totals.unavailable / totals.total) * 1000) / 10 : 0;

  return { daily, session, totals };
}

async function writeCsvFiles(rows, summary, stamp) {
  const slotCsv = path.join(REPORT_DIR, `stives-slots-${stamp}.csv`);
  const dailyCsv = path.join(REPORT_DIR, `stives-daily-summary-${stamp}.csv`);
  const sessionCsv = path.join(REPORT_DIR, `stives-session-summary-${stamp}.csv`);

  await createCsvWriter({
    path: slotCsv,
    header: [
      { id: "date", title: "Date" },
      { id: "day", title: "Day" },
      { id: "time", title: "Time" },
      { id: "session", title: "Session" },
      { id: "status", title: "Status" },
    ],
  }).writeRecords(rows);

  await createCsvWriter({
    path: dailyCsv,
    header: [
      { id: "date", title: "Date" },
      { id: "day", title: "Day" },
      { id: "total", title: "Total slots" },
      { id: "available", title: "Available" },
      { id: "unavailable", title: "Booked / unavailable" },
      { id: "utilisationPercent", title: "Utilisation %" },
    ],
  }).writeRecords(summary.daily);

  await createCsvWriter({
    path: sessionCsv,
    header: [
      { id: "date", title: "Date" },
      { id: "day", title: "Day" },
      { id: "session", title: "Session" },
      { id: "total", title: "Total slots" },
      { id: "available", title: "Available" },
      { id: "unavailable", title: "Booked / unavailable" },
      { id: "utilisationPercent", title: "Utilisation %" },
    ],
  }).writeRecords(summary.session);

  return { slotCsv, dailyCsv, sessionCsv };
}

function htmlEscape(value) {
  return String(value).replace(/[&<>'"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[c]));
}

function writeHtml(summary, stamp) {
  const dailyRows = summary.daily.map(d => `
    <tr>
      <td>${htmlEscape(formatDateHuman(d.date))}</td>
      <td>${htmlEscape(d.day)}</td>
      <td>${d.total}</td>
      <td>${d.available}</td>
      <td>${d.unavailable}</td>
      <td>${d.utilisationPercent}%</td>
    </tr>`).join("");

  const sessionRows = summary.session.map(s => `
    <tr>
      <td>${htmlEscape(formatDateHuman(s.date))}</td>
      <td>${htmlEscape(s.session)}</td>
      <td>${s.total}</td>
      <td>${s.available}</td>
      <td>${s.unavailable}</td>
      <td>${s.utilisationPercent}%</td>
    </tr>`).join("");

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Specsavers St Ives Booking Analytics</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 32px; color: #1f2937; }
    h1 { margin-bottom: 4px; }
    .muted { color: #6b7280; }
    .cards { display: flex; gap: 16px; flex-wrap: wrap; margin: 24px 0; }
    .card { border: 1px solid #e5e7eb; border-radius: 12px; padding: 18px; min-width: 180px; }
    .big { font-size: 32px; font-weight: 700; }
    table { border-collapse: collapse; width: 100%; margin-top: 16px; }
    th, td { border-bottom: 1px solid #e5e7eb; padding: 10px; text-align: left; }
    th { background: #f9fafb; }
    .note { background: #fff7ed; border: 1px solid #fed7aa; padding: 14px; border-radius: 10px; margin-top: 24px; }
  </style>
</head>
<body>
  <h1>Specsavers St Ives Booking Analytics</h1>
  <div class="muted">Generated ${htmlEscape(dayjs().format("D MMM YYYY h:mm A"))}</div>

  <div class="cards">
    <div class="card"><div class="big">${summary.totals.total}</div><div>Total appointment slots</div></div>
    <div class="card"><div class="big">${summary.totals.available}</div><div>Available slots</div></div>
    <div class="card"><div class="big">${summary.totals.unavailable}</div><div>Booked / unavailable</div></div>
    <div class="card"><div class="big">${summary.totals.utilisationPercent}%</div><div>Estimated utilisation</div></div>
  </div>

  <h2>Daily summary</h2>
  <table>
    <thead><tr><th>Date</th><th>Day</th><th>Total</th><th>Available</th><th>Booked / unavailable</th><th>Utilisation</th></tr></thead>
    <tbody>${dailyRows}</tbody>
  </table>

  <h2>Morning / afternoon split</h2>
  <table>
    <thead><tr><th>Date</th><th>Session</th><th>Total</th><th>Available</th><th>Booked / unavailable</th><th>Utilisation</th></tr></thead>
    <tbody>${sessionRows}</tbody>
  </table>

  <div class="note">
    <strong>Important:</strong> this uses the public booking flow. It can report visible appointment availability only. It cannot access private customer booking details, patient names, or appointment reasons.
  </div>
</body>
</html>`;

  const htmlPath = path.join(REPORT_DIR, `stives-dashboard-${stamp}.html`);
  fs.writeFileSync(htmlPath, html);
  return htmlPath;
}

async function maybeEmailReport(files, summary) {
  if (String(process.env.EMAIL_REPORT || "").toLowerCase() !== "true") return;

  const required = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "EMAIL_TO", "EMAIL_FROM"];
  const missing = required.filter(k => !process.env[k]);
  if (missing.length) {
    console.log(`Email report skipped. Missing secrets: ${missing.join(", ")}`);
    return;
  }

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });

  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: process.env.EMAIL_TO,
    subject: `St Ives booking availability report - ${dayjs().format("D MMM YYYY")}`,
    text: `Total slots: ${summary.totals.total}\nAvailable: ${summary.totals.available}\nBooked/unavailable: ${summary.totals.unavailable}\nEstimated utilisation: ${summary.totals.utilisationPercent}%`,
    attachments: files.map(filePath => ({ filename: path.basename(filePath), path: filePath })),
  });
}

async function main() {
  ensureReportDir();
  const stamp = dayjs().format("YYYY-MM-DD");
  const { rows, rawDays } = await collectAvailability();
  const summary = summarise(rows);
  const csvFiles = await writeCsvFiles(rows, summary, stamp);
  const htmlPath = writeHtml(summary, stamp);
  const rawPath = path.join(REPORT_DIR, `raw-detected-times-${stamp}.json`);
  fs.writeFileSync(rawPath, JSON.stringify(rawDays, null, 2));

  const files = [csvFiles.slotCsv, csvFiles.dailyCsv, csvFiles.sessionCsv, htmlPath, rawPath];
  await maybeEmailReport(files, summary);

  console.log("Report generated:");
  files.forEach(f => console.log(`- ${f}`));
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
