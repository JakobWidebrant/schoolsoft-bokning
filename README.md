[README.md](https://github.com/user-attachments/files/35856295/README.md)
# schoolsoft-bokning
A Tampermonkey userscript that searches all bookable rooms in SchoolSoft at once and tells you which ones are free at a given date and time, instead of checking the room schedules one by one.  It also helps when no single room is free: it shows rooms that are almost free, and it can suggest how to split a long lesson across two or three rooms.


# SchoolSoft – Find a Free Room

A [Tampermonkey](https://www.tampermonkey.net/) userscript that searches **all bookable rooms in SchoolSoft at once** and tells you which ones are free at a given date and time, instead of checking the room schedules one by one.

It also helps when no single room is free: it shows rooms that are *almost* free, and it can suggest how to **split a long lesson across two or three rooms**.

> **Unofficial.** This project is not affiliated with or endorsed by SchoolSoft. It only reads pages you can already open while logged in, and it does not book anything for you.

---

## Features

- 🔎 **One search for every room.** Pick a date and a time window, and the script fetches every room's schedule in parallel (6 at a time).
- ✅ **Free for the whole slot.** Rooms with no booking or lesson at all during your time window.
- 🟡 **Almost free.** Rooms that are free except for a few minutes at the start and/or end, for example *"K2 – missing 5 min at the start"*. The allowed gap is configurable (default 10 minutes).
- 🔀 **Split suggestions.** For long slots (2 h or more) where nothing is free the whole time, the script proposes plans such as `204 08:00–10:00 → 306 10:00–11:00`.
  - Every part of the plan is at least a configurable length (default 30 min).
  - Plans use at most 4 rooms, and up to 3 different plans are shown.
  - Rooms on the same floor are preferred when the switch is otherwise equally good.
- ❌ **Busy rooms with reasons.** Hover over a busy room to see what is booked and when.
- ⚠️ **Honest about uncertainty.** Rooms the script cannot judge (logged out, schedule does not cover the requested hours, unexpected page layout) are listed separately rather than reported as free.
- 💾 **Remembers your settings.** Start/end time, tolerance, minimum part length and selected rooms are stored in your browser. The date is only restored if it is still in the future.
- ⚡ **Fast repeat searches.** Fetched schedule pages are reused for 3 minutes.

## Example

Searching Tuesday 08:00–11:00 might give:

```
✅ Free the whole slot (1)
   204

🟡 Almost free (2)
   213   missing 5 min at the start
   215   missing 10 min at the end

🔀 Switch rooms during the slot (3 suggestions)
   Suggestion 1 – 2 rooms, 1 switch
   306  08:00–10:00 (120 min)  →  314  10:00–11:00 (60 min)

❌ Busy (3)    ⚠️ Could not determine (2)
```

## Installation

1. Install the [Tampermonkey](https://www.tampermonkey.net/) extension for your browser.
2. **Chrome / Edge users (important):** allow the extension to run user scripts.
   - Chrome 138 and newer: right-click the Tampermonkey icon → **Manage extension** → turn on **Allow User Scripts**.
   - Older Chrome/Edge versions: turn on **Developer mode** at `chrome://extensions`.
   - On school-managed computers an administrator may have blocked this; in that case ask your IT department.
3. Open [`hitta-ledig-sal.user.js`](hitta-ledig-sal.user.js) (use the **Raw** button on GitHub). Tampermonkey offers to install it. Click **Install**.
4. Log in to SchoolSoft and open any page under `https://sms.schoolsoft.se/nti/jsp/teacher/`. A **🔎 Find free room** button appears in the bottom-right corner.

If the button does not appear, check the number on the Tampermonkey icon while you are on the SchoolSoft page. No number means the script is not running there (permissions, wrong URL or script disabled). A number but no button means something went wrong on the page, so open the browser console (F12) and look for errors.

## Usage

1. Click the button.
2. Choose a **date**, **start time** and **end time** (5-minute steps).
3. Optionally adjust:
   - **Tolerance (min):** how many minutes a room may be missing at the start/end and still be suggested as "almost free". Set to 0 to turn this off.
   - **Minimum part (min):** the shortest stay in one room when a slot is split across several rooms.
   - **Rooms to check:** untick rooms you never want suggested.
4. Click **Search free rooms**. Press **Esc** or click outside the panel to close it.

Booking is still done in SchoolSoft as usual. The script only tells you where to look.

## How it works

For each selected room the script requests the same schedule page SchoolSoft shows you (`right_teacher_lesson_book.jsp?room=<id>&week=<iso week>`) using your existing login session, then:

1. **Parses the schedule table.** `rowspan`/`colspan` are resolved into a plain grid. Each row is 5 minutes, and time labels are used as anchors to work out the time of every row.
2. **Finds the busy intervals** for the chosen weekday. The column is found by its header text (Mån, Tis, …) with a positional fallback.
3. **Subtracts them from your time window** to get the free blocks.
4. **Classifies the room** as free, almost free, busy or unknown.
5. **Plans room switches.** A backward pass works out from which times the rest of the slot can still be covered with parts of the minimum length. A forward greedy pass then picks the room that stays free the longest. Later plans exclude the first room of earlier ones to give variety.

Everything runs in your browser. No data is sent anywhere except the requests to SchoolSoft itself.

## Configuration

Settings live at the top of the script:

| Constant | Default | Meaning |
|---|---|---|
| `ROOMS` | school's list | Room names and SchoolSoft room IDs. Set `checked: false` for rooms that should be off by default. |
| `DEFAULT_TOLERANCE` | `10` | Default "almost free" tolerance in minutes. |
| `DEFAULT_MIN_SEGMENT` | `30` | Default shortest part of a split plan, in minutes. |
| `MAX_PLANS` | `3` | Maximum number of split suggestions. |
| `MAX_SEGMENTS` | `4` | Maximum number of rooms in one split plan. |
| `CACHE_TTL_MS` | `3 min` | How long a fetched schedule page is reused. |
| `ROW_MINUTES` | `5` | Minutes per row in the SchoolSoft schedule table. |

### Using it at another school

The script is written for one SchoolSoft instance (`https://sms.schoolsoft.se/nti/...`). To adapt it:

1. Change the `@match` line and `BASE_URL` to your school's address.
2. Replace the `ROOMS` list. The room IDs are the `room=` values in the URL when you open a room in SchoolSoft's lesson book.
3. Check the table assumptions below.

## Known limitations

- **Depends on SchoolSoft's page layout.** The script reads HTML meant for people. If SchoolSoft changes the table structure, parsing may break (you will see rooms under "Could not determine" rather than wrong answers, but verify after changes).
- **Check that lessons are visible.** The result is only as good as the lesson book page. If a room's scheduled lessons are not shown there, that room will look free. Compare a few rooms with SchoolSoft after installing.
- **Week number only.** Requests send the ISO week number but no year, which is fine during a school term but may be ambiguous around New Year.
- **Fixed 5-minute rows.** If your school's table uses a different row length, change `ROW_MINUTES`.
- **Read-only.** It cannot book rooms.
- **No travel time.** Split plans assume you can move between rooms without a gap.

## Privacy and responsible use

The script uses your own logged-in session and only requests room schedule pages you are already allowed to view. Settings are stored in your browser's `localStorage` for the SchoolSoft site. Check your school's rules for automating requests before using it widely, and avoid raising the concurrency limit so you do not put unnecessary load on the server.

## Contributing

Issues and pull requests are welcome. Useful contributions include support for other SchoolSoft layouts, a configuration screen for the room list and an optional year parameter.

## License

MIT. Add a `LICENSE` file to the repository before publishing.
