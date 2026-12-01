# Figbolt on Google Play: listing and release guide

Everything to paste into Play Console, and the steps in order. Graphics are in
this folder (`icon-512.png`, `feature-graphic.png`; redraw with
`node scripts/play-store-assets.mjs`). Phone screenshots: take 2 to 8 in the
app (Home, a conversation with its approvals, an account, Ask Bolt), portrait.

## Store listing

**App name** (30 max)
Figbolt: AI CRM

**Short description** (80 max)
The CRM that fills itself in from your calls, email and DMs. You just approve.

**Full description** (4,000 max)

Figbolt is a CRM for solopreneurs and small teams that keeps itself up to date.

Most CRMs are empty because updating them is a second job. Figbolt does the typing for you. It reads the conversations you already have and turns them into accounts, contacts, deals, tasks and follow-ups. You approve each change with one tap, and nothing reaches a customer without you.

WHAT IT DOES
• Files every conversation under the right customer: phone calls, in-person meetings recorded on a Pocket AI recorder, Zoom, Google Meet and Teams calls, email, and Instagram DMs
• Voice memos: talk for a minute after a meeting and Figbolt updates the account
• Finds the promises in each conversation, yours and theirs, so nothing is forgotten
• Writes the follow-up email for you to read, edit and send
• Ask Bolt anything about a customer and get an answer with the exact quote it came from
• A daily briefing of who needs you today
• Share text from any app straight into Figbolt

BUILT TO BE TRUSTED
• Every change waits for your approval, shown exactly as it will be saved
• Connected accounts are read-only unless you approve an action
• Your workspace is private to you and the teammates you invite
• Delete your account and data at any time, in the app

PLANS
Free to start, with a monthly allowance of conversations and emails read by AI. Paid plans for solo users and teams, billed on figbolt.com.

**Category:** Business
**Contact email:** the address in `src/lib/legal.ts` (must be a mailbox you read)
**Website:** https://figbolt.com
**Privacy policy:** https://figbolt.com/privacy

## App content (Policy section)

- **Privacy policy:** https://figbolt.com/privacy
- **App access:** "All or some functionality is restricted." Give the reviewer a working demo login (create a dedicated reviewer account with sample data; do not hand out a real customer's account).
- **Ads:** No ads.
- **Content rating:** Questionnaire category "Utility, productivity, communication or other". No violence, sexual content, gambling or user-to-user public sharing. Expected rating: Everyone.
- **Target audience:** 18 and over. Not designed for children.
- **News app:** No.
- **Government app:** No. **Financial features:** None (payments are a subscription handled on the website).
- **Health:** No.
- **Account deletion:** In-app (Settings > Your account) and on the web at https://figbolt.com/delete-account.

## Data safety form

Data is encrypted in transit: **Yes**. Users can request deletion: **Yes** (https://figbolt.com/delete-account). Data is not sold and not used for advertising.

| Data type | Collected | Shared* | Purpose | Optional? |
|---|---|---|---|---|
| Name, email address | Yes | No | Account management, app functionality | Required |
| User IDs | Yes | No | Account management | Required |
| Emails (message content) | Yes | No | App functionality | Optional (only if Gmail/Outlook connected) |
| Other in-app messages (Instagram DMs) | Yes | No | App functionality | Optional (only if Instagram connected) |
| Voice or sound recordings | Yes (converted to text; audio not kept) | No | App functionality | Optional (voice memos) |
| Calendar events | Yes | No | App functionality | Optional |
| Contacts (in your CRM, entered or found in your conversations) | Yes | No | App functionality | Required for core use |
| Other user-generated content (notes, tasks, transcripts) | Yes | No | App functionality | Required for core use |
| App interactions (security/audit log) | Yes | No | Security, fraud prevention | Required |
| Purchase history (subscription) | Yes | No | Account management | Only if subscribed |

\* "Shared" in Play's sense excludes service providers processing data on Figbolt's behalf (hosting, AI processing, payments), so these are "No". The privacy policy names those providers.

## Permissions to explain if asked

- **Microphone (RECORD_AUDIO):** voice memos and recording a meeting in the app. Asked only the first time you record.
- **Internet:** the app is Figbolt's web service.

## Release steps

1. **Developer account:** play.google.com/console, $25 one-time, identity verification. An *organisation* account (needs a free D-U-N-S number) skips the next step; a *personal* account needs it.
2. **Closed test (personal accounts):** at least 12 testers opted in for 14 continuous days before you can apply for production.
3. **Upload key (once):** in Git Bash, `bash scripts/android-upload-key.sh`, then add the two GitHub secrets it tells you. Back up `~/figbolt-keys/upload.p12` and its password somewhere safe.
4. **Build:** GitHub > Actions > "Android release (Google Play)" > Run workflow, version `1.0`. Download `figbolt-release-aab-1.0` from the run.
5. **Create the app** in Play Console (default language English (US), App, Free), leave Play App Signing on, and upload the `.aab` to the Internal testing track first, then Closed testing.
6. Fill in the listing, App content and Data safety from this page, and submit for review.
7. For each update: run the workflow again with a higher version (`1.0.1`), and upload the new `.aab`.

## Known review risk

Google can reject apps that only wrap a website ("minimum functionality"). The app adds things the website cannot do on a phone: Share to Figbolt from any app, long-press shortcuts (voice memo, Ask Bolt, approvals), and microphone recording. Push notifications for approvals would strengthen this further; they need a Firebase project (free) and are the next step if review asks for more.
