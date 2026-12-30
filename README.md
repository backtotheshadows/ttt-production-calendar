# TTT Production Calendar

A desktop web app for planning studio production time. Each circle is 4 hours of work, placed in daily streams; deadlines and milestones are lines across the board. Data is shared live through Firebase (Firestore), and only the emails listed in `firestore.rules` can sign in and see it.

## Files

- `public/index.html`: the whole calendar (HTML, CSS, JS).
- `public/config.js`: your Firebase web settings (not secret).
- `public/fb.js`: built Firebase code. Rebuild with `npm run build` after editing `src/fb.js`.
- `firestore.rules`: who can read and write the data.
- `firebase.json`: Firebase Hosting and rules settings.

## One-time Firebase setup

1. In the [Firebase console](https://console.firebase.google.com/), open (or create) the project for the calendar.
2. **Build > Firestore Database > Create database** (production mode, a US region).
3. **Build > Authentication > Get started > Sign-in method > Email/Password > Enable.**
4. **Authentication > Users > Add user** for you and for your assistant, each with a password.
5. **Project settings > General > Your apps > Add app > Web (</>)**. Copy the `firebaseConfig` values into `public/config.js`.
6. Put your two emails (lowercase) in `firestore.rules` and `database.rules.json`.
7. **Databases & Storage > Realtime Database > Create database** (United States, locked mode). Copy its URL into `databaseURL` in `public/config.js`. This powers live cursors and follow mode.

## Deploy (Firebase Hosting)

```
npm install
npm install -g firebase-tools
firebase login
firebase use --add            # pick the project
npm run deploy                # builds fb.js, deploys the site and both sets of rules
```

## Custom subdomain

Firebase console > **Hosting > Add custom domain**, enter e.g. `calendar.yourstudio.com`, then add the DNS records it shows at your domain provider. Firebase issues the HTTPS certificate automatically (can take up to a day).

Also add the subdomain under **Authentication > Settings > Authorized domains** if it isn't listed.

## Hosting elsewhere instead

The `public/` folder is a plain static site. You can upload it to any web host; you still need step 6 and `firebase deploy --only firestore:rules` for the security rules, and the host's domain must be in Authorized domains.

## Airtable sync (functions/)

Two-way sync between The Board and the Airtable base "Two Three Two 2027". Projects are created in
Airtable only; the Board edits status, colour, notes, hours and B dates. Settings and field ids are in
`functions/config.js`. Runs on Firebase Functions (Blaze plan); the Airtable token lives in Secret Manager.

- `pushBoard`: a Board edit to a shared field goes to Airtable within seconds.
- `pullAirtable`: every 3 minutes, 7 AM to 11 PM New York time, Airtable changes come to the Board.
- `syncNow`: manual run, `GET .../syncNow?key=<SYNC_KEY>`.

First-time setup, from this folder on the Mac:

    npx -y firebase-tools@latest functions:secrets:set AIRTABLE_TOKEN
    cd functions && npm install && cd ..
    npx -y firebase-tools@latest deploy --only functions

Function changes are deployed this way (GitHub only publishes the site).
