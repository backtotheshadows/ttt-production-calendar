// Firebase web settings for the calendar.
// Firebase console > Project settings > General > Your apps > Web app > "SDK setup and configuration" > Config.
// These values are not secret: access is controlled by sign-in and by firestore.rules.
window.TTT_CONFIG = {
  firebase: {
    apiKey: "PASTE_API_KEY",
    authDomain: "PASTE_PROJECT_ID.firebaseapp.com",
    projectId: "PASTE_PROJECT_ID",
    storageBucket: "PASTE_PROJECT_ID.firebasestorage.app",
    messagingSenderId: "PASTE_SENDER_ID",
    appId: "PASTE_APP_ID"
  }
};
