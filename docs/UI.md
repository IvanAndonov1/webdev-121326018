# UI checklist

<!-- Exercise 4 hands this in. Tick an item only when you have checked it, and replace
     the "how I checked" line with what you actually did. An unticked box is not a
     failure: it is a gap you then write into READINESS.md. A ticked box you cannot
     demonstrate at the defence is worse than an unticked one. -->

"Modern" is not a style. It is a short list of things a user notices when they are
missing: the screen tells you what is happening, you can get through it with a keyboard,
the text is readable, and nothing jumps around while it loads.

The December 4, 2026 audit used Playwright, Chromium 159, and axe-core 4.14 against a local StudySync instance with disposable PostgreSQL data. It exercised the sign-in form, group management, model fallback, and session scheduling and editing, including delayed, empty, rejected, and successful responses. The project owner's December 2 keyboard and hosted checks are recorded below.

## Layout and typography

- [x] **One spacing scale and one type scale.** Sizes come from a small set of design tokens, not from numbers typed where they were needed.
  - how I checked: All three pages load `public/styles.css`. A Node source assertion verified that every explicit margin, padding, gap, and font-size declaration uses the shared `--space-*` or `--type-*` scale, apart from zero and automatic spacing.
- [x] **Responsive at 380, 768 and 1280 pixels wide.** No horizontal scrollbar, no text running under another element.
  - How I checked: At each of 380, 768 and 1280 CSS pixels, Chromium rendered Sign In, Study Groups, and Study Sessions in their initial and representative dynamic states. At all 39 page-state measurements the document width equaled the viewport width, with no text ranges outside the viewport or covered at the sampled hit points. Screenshots included a long unbroken group name and a long session title.
- [x] **Nothing jumps while the page loads.** Images and cards reserve their space before their content arrives.
  - How I checked: On December 2, 2026, I manually observed the application while its pages and content loaded. I did not see unexpected visible movement or jumping in the layout. I also reviewed the existing loading and populated Study Sessions screenshots. This was a visual check. The Sessions panel and upcoming list now have minimum block sizes in CSS. The updated layout still needs a browser Performance trace or equivalent measurement.

## The four states, on every screen

A screen that only handles "it worked" is a screen that lies to the user on the day it matters.

- [x] **Loading.** Something tells the user the app is working, within about 100 ms.
  - How I checked: In the earlier Chromium audit, visible feedback for sampled actions appeared in 14.4–29.5 ms with requests delayed. The group-selection indicator now appears beside the selector. The earlier Study Groups navigation samples took 105.3–117.5 ms, with a separate sample at 160.7 ms. Those measurements preceded the change that moved initial feedback above the form fields.
  - Targeted Playwright loading measurement. On December 6, 2026, Playwright ran in Codespaces with Chromium 134.0.6998.35 and a 380 × 800 CSS pixel viewport, opening a fresh page for each sample. Chromium Element Timing measured from navigation start to the first in-viewport paint of the loading text on the local frontend. The test intercepted and held the API responses, verified that the text stayed visible while they were pending, and checked that it cleared after release. Study Groups measured 92 ms, 60 ms, and 44 ms. Study Sessions measured 52 ms, 40 ms, and 36 ms. All six samples met the approximately 100 ms target.
- [x] **Empty.** The screen says what this list is for and what to do next, instead of showing nothing.
  - how I checked: Stubbed empty group and session API responses and verified that both Sessions empty messages become visible. The supplied capture shows “No upcoming sessions for this group yet” after the last session was cancelled. The no-memberships message links to browsing. Ran `loadSessions` against empty responses with both roles and verified that owners are directed to the scheduling form and members are directed to the owner. The supplied capture shows the earlier copy.
- [x] **Error.** A sentence a person can read. Never a raw JSON body, never a stack trace, never just "Error".
  - How I checked: Aborted the selected group’s sessions request in Chromium and verified “Sessions could not be loaded. Please try again.” The screenshot below shows the current message. Also exercised an invalid local sign-in, a failed group list request, and a rejected join while the rest of each page remained available.
- [x] **Success.** The user can see that what they did took effect, without reloading the page to find out.
  - how I checked: The existing success capture shows “Session scheduled.” beside the updated Upcoming sessions list. Reviewed the login status before redirect and the group/session handlers that update status and refresh their lists in place.

## Keyboard and accessibility

- [x] **The main flow works with the keyboard alone.** Sign in, do the core action, sign out, without touching the mouse.
  - How I checked: On December 2, 2026, I manually completed the application's main workflow using keyboard navigation. I verified that signing in, navigating between relevant controls, performing the main application action, and logging out could be completed without using the mouse.
- [x] **The focused element is visible.** A `:focus-visible` outline that is not switched off.
  - How I checked: On December 2, 2026, I manually navigated through interactive elements using Tab and confirmed that the focused control was visually identifiable. The shared stylesheet also contains a 3px focus-visible outline. The separate DevTools Console inspection reported focus-visible false and outline none at the time of those queries, so the Console result is not used as evidence of the rendered focus indicator. This checklist item is supported by manual observation and stylesheet inspection.
- [x] **Text contrast is at least 4.5:1.** Name the tool you measured with.
  - How I checked: Ran axe-core contrast checks on all 39 rendered states and calculated WCAG contrast from Chromium’s computed text and background colors. The lowest sampled text ratio was 6.16:1. The browser’s pressed navigation link was initially 3.82:1 against the page background. Retesting with explicit link colors measured 8.34:1 for the pressed link. Visited links use the same dark blue.
- [x] **Every input has an accessible label.**
  - How I checked: Chromium’s Accessibility API, inspected through the Chrome DevTools Protocol, reported names derived from associated labels for all 11 form controls across Sign In, Study Groups, and Study Sessions. Axe-core detected no missing input labels or select names. The HTML has a matching `label[for]` for every input, select, and textarea ID. No human screen-reader listening session was performed, so spoken labels and announcements were not directly tested.
- [x] **The page has a correct `<title>` and `lang`.**
  - how I checked: Parsed all three HTML files and confirmed `lang="en"` and distinct titles for Sign in, Study Groups, and Study Sessions.
- [x] **Touch targets are at least 44 pixels.**
  - How I checked: Measured the rendered rectangles of all visible StudySync anchors, buttons, inputs, selects and textareas in 39 browser states at the three requested widths. All 420 measurements were at least 44 × 44 CSS pixels, including dynamic edit/cancel buttons, owner and join actions, and the empty-state link. The minimum measured width of these elements was 85.33 pixels and the minimum height was 44 pixels. Chromium’s embedded date/time picker triggers initially measured 20 × 20 CSS pixels. After the CSS adjustment, both picker triggers measured 44 × 44 in all 24 observations.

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

Sessions state captures include the error reproduced in Chromium at 380 CSS pixels.

![Study Sessions waiting for the initial group list](ui/slow.png)

![Study Sessions with no upcoming sessions after cancellation](ui/empty.png)

![Study Sessions after a successful schedule request, with the session in the list](ui/success.png)

![Current Study Sessions network error after the selected group’s sessions request was aborted](ui/error.png)

[Populated Sessions view](ui/normal_session.png)

### Study Groups and suggestions

![Suggestion request in progress](ui/slow_ai.png)

![Kubernetes suggestions labeled as AI output](ui/kubernetes.png)

![Deterministic fallback suggestions](ui/fallback.png)

![Group overview showing membership and owner actions](ui/study_group.png)

[Second capture of the fallback panel](ui/ai_suggestion.png)
