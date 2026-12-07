// The task list for each game. The Android app also fetches this file from
// the website (see lib/game-data.js), so edits here reach the app without a
// new APK once they're pushed. Two rules for that:
//   - Add new tasks at the END of a list: checkmarks and hidden items are
//     saved by position. Renaming a task in place is fine.
//   - DATA_FORMAT says which layout this file uses. Bump it (and
//     SUPPORTED_DATA_FORMAT in lib/game-data.js) only for a change older
//     apps can't handle, like a new kind of task or a new game.
//     Format 2: Petit Planet, and `resetHour` (when a game's day resets,
//     0-23 local time; 4 if left out).
export const DATA_FORMAT = 2;

export const games = [
    {
        id: "gi",
        name: "Genshin Impact",
        badge: "GI", icon: "gi-icon.png",
        style: "gi-theme",
        daily: [
            "Login",
            "Commissions",
            "Expedition",
            "Resin",
            { label: "Traveler's Tales", optional: true },
            { label: "Blessing of the Welkin Moon", optional: true }
        ],
        weekly: [
            "Trounce Domain", "Cook", "Forge",
            { label: "Special Recruitment Project", optional: true },
            "Furnishings", "Realm Depot", "Traveling Salesman",
        ],
        monthly: ["Stardust Exchange"],
        // Endgame modes, all running at the same time on their own cycles:
        // Spiral Abyss (new season on the 16th), Imaginarium Theater (the
        // 1st) and Stygian Onslaught (~5-week periods that follow the
        // version schedule, so its reset comes from the live calendar).
        // See the reset checks in script.js. Append new ones at the end:
        // checked/hidden state is keyed by position.
        abyss: [
            { label: "Spiral Abyss", optional: true },
            { label: "Imaginarium Theater", optional: true },
            { label: "Stygian Onslaught", optional: true },
        ],
    },
    {
        id: "hi3",
        name: "Honkai Impact 3rd",
        badge: "HI3", icon: "hi3-icon.png",
        style: "hi3-theme",
        daily: [
            "Daily Login", "Mei's Snacks", "Material Events", "Coin Collection",
            "Expeditions", "Errands", "Commissions", "Logistics Terminal",
        ],
        weekly: [
            "BP Chest", "Weekly Share", "Weekly Quiz", "Homu Hoard", "Contributions",
            "Realms of Battle", "Universal Mirage", "Mirage Store", "Elysian Realm", "Elysian Shop",
        ],
        monthly: ["Armada Terminal", "War Treasury"],
    },
    {
        id: "hsr",
        name: "Honkai: Star Rail",
        badge: "HSR", icon: "hsr-icon.png",
        style: "hsr-theme",
        daily: ["Daily Training", "Assignments"],
        weekly: ["Echo of War", "Simulated Universe/Currency Wars"],
        monthly: ["Embers Exchange", "Self-Modeling Resin"],
    },
    {
        id: "zzz",
        name: "Zenless Zone Zero",
        badge: "ZZZ", icon: "zzz-icon.png",
        style: "zzz-theme",
        daily: [
            "Login",
            "Dennies",
            "Battery Charge",
            { label: "Agent Trust", optional: true },
            {
                label: "Errands",
                min: 4,
                // "Login" here is the same task as the standalone Login item
                // above, not a separate errand - script.js keeps the two
                // checkboxes mirrored so checking either one checks both.
                sub: ["Login", "Coffee", "Divination/Scratch Card", "Video Store", "Suibian Temple", "Agent Invite"],
            },
        ],
        weekly: ["Ridu Weekly", "Notorious Hunt", "Hollow Zero"],
        monthly: ["Fading Signal", "Bangbuck", "Scott Outpost | Logistic Shop"],
    },
    {
        id: "pp",
        name: "Petit Planet",
        badge: "PP", icon: "pp-icon.png",
        style: "pp-theme",
        // Resets at 6am, two hours after the others. No weekly or monthly
        // lists: a game without one simply doesn't get that tab.
        resetHour: 6,
        daily: [
            "Mailbox",
            "Footprints",
            "Daily Drifting Star",
            "Crops",
            "Neighbor Chats & Gifts",
            "Archiboo",
            "Lumi Mart",
            "Glenn's Shop",
            "Stardash Orders",
            "Galactic Bazaar",
            { label: "Starsea Voyage", optional: true },
        ],
    },
];
