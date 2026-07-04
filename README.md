# Specsavers St Ives Booking Analytics

This project checks the public Specsavers St Ives appointment booking page and creates a daily availability report.

It generates:

- Slot-by-slot CSV report
- Daily utilisation summary CSV
- Morning / afternoon session summary CSV
- HTML dashboard
- Raw detected appointment times JSON
- Optional email delivery via GitHub Secrets

## Important limitation

The public booking page can only show available appointment times. This project cannot access private patient data, customer names, booking reasons, or internal appointment records. Any slot that is not visible publicly is treated as `Booked / unavailable`.

## Upload using GitHub Desktop

1. Create a new private repository in GitHub Desktop.
2. Copy all files from this folder into the repository folder.
3. Commit the files.
4. Publish the repository to GitHub.
5. Open the repository on GitHub.
6. Go to **Actions**.
7. Choose **Daily Specsavers St Ives Booking Analytics**.
8. Select **Run workflow**.
9. Download the report from **Artifacts** after the run completes.

## Daily schedule

The workflow is set to run at 21:00 UTC, which is 7:00 AM Sydney during AEST.

During daylight savings, update `.github/workflows/daily-report.yml` from:

```yaml
- cron: "0 21 * * *"
```

to:

```yaml
- cron: "0 20 * * *"
```

## Optional email delivery

To email the report automatically, add these repository secrets in GitHub:

- `EMAIL_REPORT` = `true`
- `SMTP_HOST`
- `SMTP_PORT`
- `SMTP_USER`
- `SMTP_PASS`
- `EMAIL_TO`
- `EMAIL_FROM`

For Gmail, you generally need an app password, not your normal Google password.

## Local testing

```bash
npm install
npx playwright install chromium
npm run report
```

Reports will appear in the `reports` folder.
