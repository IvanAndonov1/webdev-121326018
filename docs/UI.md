# UI checklist

<!-- Exercise 4 hands this in. Tick an item only when you have checked it, and replace
     the "how I checked" line with what you actually did. An unticked box is not a
     failure: it is a gap you then write into READINESS.md. A ticked box you cannot
     demonstrate at the defence is worse than an unticked one. -->

"Modern" is not a style. It is a short list of things a user notices when they are
missing: the screen tells you what is happening, you can get through it with a keyboard,
the text is readable, and nothing jumps around while it loads.

The automated browser pass is blocked in this Codespace. No browser binary or runner was available, the temporary Playwright install failed with DNS error `EAI_AGAIN` for `registry.npmjs.org`, and the Chromium package download could not resolve `deb.debian.org`. The eight open items retain their source evidence and still need rendered-browser verification against the local app.

## Layout and typography

- [x] **One spacing scale and one type scale.** Sizes come from a small set of design tokens, not from numbers typed where they were needed.
  - how I checked: All three pages load `public/styles.css`. A Node source assertion verified that every explicit margin, padding, gap, and font-size declaration uses the shared `--space-*` or `--type-*` scale, apart from zero and automatic spacing.
- [ ] **Responsive at 380, 768 and 1280 pixels wide.** No horizontal scrollbar, no text running under another element.
  - how I checked: Reviewed the grid and 640px breakpoint in `public/styles.css`. In browser device mode, open Sign in, Study Groups, and Study Sessions at 380, 768, and 1280 CSS pixels and check for horizontal scrolling and overlapping text, including with populated cards and long group and session names. Action rows and long card text now wrap.
- [ ] **Nothing jumps while the page loads.** Images and cards reserve their space before their content arrives.
  - how I checked: Reviewed the Sessions loading and populated captures and the initially hidden workspace in `public/sessions.html`. The workspace has no reserved footprint. Throttle the list requests and record a browser Performance trace to inspect layout shifts as the workspace and cards appear.

## The four states, on every screen

A screen that only handles "it worked" is a screen that lies to the user on the day it matters.

- [ ] **Loading.** Something tells the user the app is working, within about 100 ms.
  - how I checked: Reviewed the initial loading markup and the scripts that set loading feedback before awaiting requests. A pending fetch stub showed the Sessions loading message and the supplied capture shows the initial group request under browser throttling, as recorded in the draft. Record a browser Performance trace for sign-in and list loading to verify the first visible feedback within about 100 ms.
- [x] **Empty.** The screen says what this list is for and what to do next, instead of showing nothing.
  - how I checked: Stubbed empty group and session API responses and verified that both Sessions empty messages become visible. The supplied capture shows “No upcoming sessions for this group yet” after the last session was cancelled. The no-memberships message links to browsing. Ran `loadSessions` against empty responses with both roles and verified that owners are directed to the scheduling form and members are directed to the owner. The supplied capture shows the earlier copy.
- [x] **Error.** A sentence a person can read. Never a raw JSON body, never a stack trace, never just "Error".
  - how I checked: The existing Sessions capture shows “Failed to fetch.” A rejected fetch stub verified that the working-tree Sessions list now displays “Sessions could not be loaded. Please try again.” Node DOM and fetch stubs also verified readable network errors in login, group and course loading, joining, deletion, saving, session cancellation and saving, and suggestion requests. Capture the corrected Sessions error in DevTools by blocking GET /api/groups/:id/sessions and opening the selected group.
- [x] **Success.** The user can see that what they did took effect, without reloading the page to find out.
  - how I checked: The existing success capture shows “Session scheduled.” beside the updated Upcoming sessions list. Reviewed the login status before redirect and the group/session handlers that update status and refresh their lists in place.

## Keyboard and accessibility

- [ ] **The main flow works with the keyboard alone.** Sign in, do the core action, sign out, without touching the mouse.
  - how I checked: Reviewed the native form controls and links. In a browser, use Tab, Shift+Tab, Enter, and Space to sign in, join a group or schedule a session, and log out without the mouse.
- [ ] **The focused element is visible.** A `:focus-visible` outline that is not switched off.
  - how I checked: Found a shared 3px `:focus-visible` outline in `public/styles.css` and no rule that removes it. Tab through the rendered pages, including dynamically added actions, to confirm the outline stays visible and unclipped.
- [ ] **Text contrast is at least 4.5:1.** Name the tool you measured with.
  - how I checked: Recomputed WCAG contrast in Python from the CSS color values. Body text on the page background is 17.06:1, muted text on white 7.58:1, muted on pale blue 6.96:1, primary blue on white 6.70:1, error on white 6.47:1, success on white 7.13:1, white on primary blue 6.70:1, and white on secondary dark 10.35:1. Check rendered colors in DevTools, including browser-default visited links and placeholders, before ticking this item.
- [ ] **Every input has a label** a screen reader reads, not just placeholder text.
  - how I checked: Parsed all three HTML files and verified explicit matching labels on all 11 inputs, selects, and textareas. Inspect their names in the browser accessibility tree and confirm the announcements with a screen reader.
- [x] **The page has a correct `<title>` and `lang`.**
  - how I checked: Parsed all three HTML files and confirmed `lang="en"` and distinct titles for Sign in, Study Groups, and Study Sessions.
- [ ] **Touch targets are at least 44 pixels.**
  - how I checked: Reviewed The CSS now specifies 44px minimum height and width for buttons, form fields, navigation links, and the empty-state “Browse study groups” link. At 380, 768, and 1280 CSS pixels, inspect the bounding rectangle of every visible link, button, input, select, and textarea, including dynamically added actions and the empty-state link. Both dimensions must be at least 44 CSS pixels.

## The model feature

- [x] **It shows that it is thinking.** A model call is slow and a free service may have been asleep; a frozen button is the worst possible answer.
  - how I checked: The loading capture shows “Loading model suggestions…”. The submit handler sets the message and disables the button before awaiting the response.
- [x] **It shows when it failed,** and the rest of the screen still works.
  - how I checked: The fallback capture shows a labeled deterministic fallback with usable suggestions. The draft records that this capture was taken with the provider key absent. Stubbed a fallback response and verified that the suggestion button becomes enabled and a subsequent group join shows success while fallback stays visible.
- [x] **The user can tell the model's suggestion from a fact.** It is labelled as a suggestion, not presented as data the app knows.
  - how I checked: The Kubernetes capture shows “AI suggestions — review these before using them” above the result. The browser code renders suggestions as text.

## Decisions

- [x] **Dark mode, or a written decision not to have one.**
  - What I decided and why — Keep the shared light theme for the coursework. A second theme would require a second set of contrast and focus checks for the same study flow.

## Evidence

### Study Sessions

The four Sessions states are included below. The error screenshot shows the earlier message. The current message was verified with a stubbed request.

![Study Sessions waiting for the initial group list](ui/slow.png)

![Study Sessions with no upcoming sessions after cancellation](ui/empty.png)

![Study Sessions after a successful schedule request, with the session in the list](ui/success.png)

![Earlier Sessions network error showing the browser exception](ui/error.png)

The error capture predates the friendlier message in the working tree. Capture the updated error by blocking the selected group’s sessions request. [Populated Sessions view](ui/normal_session.png)

### Study Groups and suggestions

![Suggestion request in progress](ui/slow_ai.png)

![Kubernetes suggestions labeled as AI output](ui/kubernetes.png)

![Deterministic fallback suggestions](ui/fallback.png)

![Group overview showing membership and owner actions](ui/study_group.png)

[Second capture of the fallback panel](ui/ai_suggestion.png)
