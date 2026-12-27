<p align="center"><img src="web/public/icon.svg" width="96" alt=""></p>

# Mailroom

All your Gmail accounts in one inbox, running on your own computer.

![The inbox, with a tab for each account](docs/inbox.png)

Each account is a tab, and the window takes the colour of the one you are in, so you always know where you are and which address you are replying from. There is no Mailroom server: the app talks to Gmail directly, and your mail stays with you.

*The screenshots show the built-in sample mail. Every person and address in them is made up.*

## Quick start

You need [Node.js](https://nodejs.org/) 24 or newer. Developed and tested on Linux.

```sh
git clone https://github.com/ros4n/mailroom.git
cd mailroom
npm install
npm run build
npm start
```

Open <http://localhost:4815>. Choose **Try it with sample mail** to look around before you add an account.

## Adding an account

### App password (easiest)

1. Turn on [2-Step Verification](https://myaccount.google.com/signinoptions/twosv) for the account.
2. Create an [app password](https://myaccount.google.com/apppasswords) and name it Mailroom.
3. Paste the address and the 16 letters into Mailroom.

School and work accounts may have app passwords switched off by their admin. Then try Google sign-in; the admin can block that too.

### Google sign-in (one setup, then one click per account)

1. In the [Google Cloud console](https://console.cloud.google.com/) create a project.
2. Open *Google Auth Platform*, choose *External*, and add the scope `https://mail.google.com/` under *Data access*.
3. Under *Audience*, publish the app to *In production*. In *Testing*, Google signs you out every 7 days.
4. Under *Clients*, create a client of type *Desktop app*. Copy the client ID and secret into Mailroom.

Google shows an "unverified app" warning because the app is private to you: choose Advanced, then continue.

## What it does

**Reading**
- One inbox for every account, or one account at a time
- New mail by push, desktop notifications, one-time codes with a copy button
- Archive, bin, spam, star, labels, snooze, bulk actions, and undo
- Instant search over stored mail, and Gmail's own search for older mail
- One-click unsubscribe

**Knowing what needs doing**
- **Today** gathers sign-in codes, deadlines and appointments, mail that asks you something, mail nobody answered, and parcels
- **Waiting** lists mail you sent that has no answer yet. After a few days it says so and has a follow-up ready to edit
- **New senders** holds mail from people who never wrote to you before, until you allow or block them
- **Classroom** turns the mail from Google Classroom into a list of what to hand in, with posts, marks and a link to each assignment. Homework with a due date is in Today too
- All of it is worked out on your computer with plain rules. No mail is sent to an AI service

**Writing**
- Replies from the address the mail came to
- Signatures, attachments, drafts, undo send, send later
- A small photo of each person when Google has mailed you one, otherwise their first letter

**Privacy**
- Pictures can stay hidden until you ask, so senders can't see that you opened a mail
- Invisible tracking pictures are always removed
- Mail is shown in a sealed frame: no scripts, no forms

**Comfort**
- Folder panel and mail list that you can drag to any width; double-click the edge to reset
- Light and dark mode, a layout for narrow windows, keyboard shortcuts (press `?`)

![Writing a mail](docs/compose.png)

![Dark mode](docs/dark.png)

## Keyboard shortcuts

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| `J` / `K` | Next / previous mail | `R` / `A` / `F` | Reply / reply all / forward |
| `E` | Archive | `C` | Write |
| `#` | Move to bin | `Ctrl` `Enter` | Send |
| `!` | Report spam | `/` | Search |
| `S` | Star | `X` | Select |
| `U` | Mark as unread | `Z` | Undo |
| `B` | Snooze | `0`, `1` to `9` | All accounts, one account |
| `T` | Today | `I` | Inbox |

## Your data and safety

- Mail, drafts and settings are stored in `~/.local/share/mailroom` (or in `hulak`, the app's first name, if that folder is already there).
- Passwords and tokens are encrypted, but the key is in the same folder. Anyone who can use your computer account can read your mail. **Never share, sync or commit that folder.**
- **Do not put Mailroom on the internet.** It has no login of its own, and only answers to the computer it runs on.
- Besides Gmail, it contacts Google's image server for profile photos, the websites whose pictures you let a mail show, and a sender's unsubscribe address when you press Unsubscribe.

## Good to know

- When Gmail can't be reached, Mailroom keeps trying by itself: after 5 seconds, then 10, 20, up to every 2 minutes. The page counts down to the next try and has a **Try now** button. It also tries at once when the internet comes back or the computer wakes up.
- Mailroom must be running for scheduled mail to go out and for snoozed mail to come back.
- Snoozes, scheduled mail and drafts written here live in Mailroom, not in Gmail.
- Today finds dates and questions in English mail. It can miss some, so it does not replace reading your inbox.
- Classroom is made from the mail Google Classroom sends you, so it needs no extra sign-in and shows only what was mailed (in English). Classroom sends no mail when you hand something in, or when a teacher changes a due date: press **Mark as handed in** yourself, and check the date in Classroom when it matters.
- New senders starts from the day you add an account: everyone who wrote before that is already known, and so is anyone you have written to and their company. Mail with a sign-in code always comes through. Held mail causes no notification, but the inbox tells you it is there. You can switch this off in Settings.
- Blocking a sender moves their mail to the Gmail bin, now and whenever they write again. Settings has a list to unblock them.
- It keeps the newest 1,000 mails per account. **Get older mail** adds 500 at a time.
- Account photos come from the security alerts Google mails you, because app passwords give no access to your profile. You can also choose any picture in Settings.

## Settings for advanced use

| Variable | What it changes | Default |
| --- | --- | --- |
| `PORT` | Where the page is served | `4815` |
| `MAILROOM_DATA` | Where mail and accounts are stored | `~/.local/share/mailroom` |

## Start it when you log in (Linux)

`extras/` has a systemd user service and an app menu entry. The service expects the project in `~/mailroom`; change `WorkingDirectory` in it if yours is elsewhere.

```sh
mkdir -p ~/.config/systemd/user ~/.local/share/applications ~/.local/share/icons/hicolor/scalable/apps
cp extras/mailroom.service ~/.config/systemd/user/
cp extras/mailroom.desktop ~/.local/share/applications/
cp web/public/icon.svg ~/.local/share/icons/hicolor/scalable/apps/mailroom.svg
systemctl --user daemon-reload
systemctl --user enable --now mailroom
```

Useful later:

```sh
systemctl --user status mailroom       # is it running?
systemctl --user restart mailroom      # after changing server code
journalctl --user -u mailroom -n 50    # what went wrong
```

To remove it (this keeps your mail and accounts):

```sh
systemctl --user disable --now mailroom
rm ~/.config/systemd/user/mailroom.service ~/.local/share/applications/mailroom.desktop ~/.local/share/icons/hicolor/scalable/apps/mailroom.svg
```

## Working on it

| Path | What is there |
| --- | --- |
| `server/engine.js` | Sync with Gmail over IMAP |
| `server/index.js` | The local API |
| `server/send.js` | Sending, undo send and scheduled mail |
| `server/focus.js` | Today, Waiting and New senders |
| `server/classroom.js` | Reads the mail from Google Classroom |
| `server/insight.js` | The rules that find dates and questions in a mail |
| `server/db.js` | Storage (SQLite) and encryption of passwords |
| `web/src` | The page (React) |
| `test` | Tests, and a stand-in for Gmail |

```sh
npx playwright install chromium   # once, for the browser tests
npm run build                     # the browser tests use the built page
npm test
```

The tests run against a local server that imitates Gmail, so they never touch a real account. To try changes without touching your own mail, start a second copy with its own folder:

```sh
MAILROOM_DATA=/tmp/mailroom-try PORT=4899 npm start
```

Built with [React](https://react.dev/), [Vite](https://vite.dev/), [Express](https://expressjs.com/), [ImapFlow](https://imapflow.com/), [Nodemailer](https://nodemailer.com/) and Node's own SQLite. Not affiliated with Google.
