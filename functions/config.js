// Airtable base "Two Three Two 2027". Field and table ids, so renaming a field in Airtable doesn't break the sync.
module.exports = {
  base: 'appaOC2swUyqNoLhX',
  t: {proj: 'tblGWIGvLtwbMkdT3', dates: 'tblq4hbRyjO7zdWDD'},
  f: {
    // Project Overview
    name: 'fldCZFh11puyNA86F',     // Name Formula (read-only on the Board)
    ini: 'fldk6aPL6n0BTukyE',      // Initials new, from Photographer (read-only on the Board)
    status: 'fldYtk9DIDlXxKnrK',   // Retouching Status
    prod: 'fldjFidUu8qoBkBOs',     // Production Status
    color: 'fldKBG34n4DR0y7sh',    // Project Color
    notes: 'fldJ6OETYO7mbK4xP',    // Production Notes (Brent is switching it to long text)
    hours: 'fldC5gCCJyfO1sQEY',    // Board hours (number, added for the Board)
    // Dates
    dBoard: 'fldTyjACAEmcO2PBP', dKind: 'fldfGazWAJG1HMOMf', dLabel: 'fld4UGVXJ4aqB843C', dTime: 'fld5d31AWZHN7O5SU',
    dDate: 'fldw2GFipJBa2ZULV', dNote: 'fldpJyvVV5JFlKzJY', dProj: 'fldeHIZs26Aco24jB', dBoardId: 'fldLXQuqqVzP2U6vt',
  },
  // First link of a project that has dates on both sides:
  // 'merge' keeps every Airtable date and adds Board dates Airtable lacks (Airtable's start/deadline win);
  // 'airtable' takes Airtable's dates only; 'board' makes Airtable match the Board (deletes Airtable B dates).
  firstLinkDates: 'merge',
  // In 'merge', when both sides have a different start or deadline: 'board' or 'airtable' wins.
  firstLinkEnds: 'board',
  // Test mode: only projects whose name starts with this sync. Empty = all projects.
  testPrefix: '',
  // Same rule as Brent's "Retouchng Status" view: hide these Production Status values.
  hideProduction: ['Potential', 'Delivered', 'Copy to archive server', 'Ongoing art/ Misc', 'Delete from server', 'Archived', 'Not Awarded/ Cancelled', '_Vacations', 'Declined by 232'],
  // Every 3 minutes from 7 AM to 11 PM New York time: about 25k of the plan's 100k Airtable calls a month.
  // Board edits don't wait for this; they go to Airtable within seconds.
  schedule: '*/3 7-22 * * *',
  syncKey: process.env.SYNC_KEY || '',
  // The Board's 40 colours, in Airtable's order: per family Light2, Light1, Bright, Dark1.
  palette: ['c6dcff','abc5fd','416ddc','3153a8','cfebfe','a4dafd','7ac8fd','3d679e','d1f4f0','a1eae0','7cdcd4','44716d','d9f5d2','b0df97','4e8925','352a12','f9eab7','f4d571','eeb92d','9c6015','f7dfcc','ecb58e','b9460b','933033','f3d3df','e9a4be','bc063d','971442','efd0fa','e095eb','bd05a4','920d7f','ddd9fb','b9adf9','6d3aea','5835aa','e6e8ef','c4c6cb','5d616d','3b3d40'],
};
