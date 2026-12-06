const groupSelect = document.querySelector('#selected-group');
const groupsLoading = document.querySelector('#groups-loading');
const groupsEmpty = document.querySelector('#groups-empty');
const groupsError = document.querySelector('#groups-error');
const workspace = document.querySelector('#session-workspace');
const ownerGuidance = document.querySelector('#owner-guidance');
const sessionForm = document.querySelector('#session-form');
const sessionFormTitle = document.querySelector('#session-form-title');
const sessionSubmit = document.querySelector('#session-submit');
const editCancel = document.querySelector('#session-edit-cancel');
const sessionStatus = document.querySelector('#session-status');
const sessionsLoading = document.querySelector('#sessions-loading');
const sessionsEmpty = document.querySelector('#sessions-empty');
const sessionsError = document.querySelector('#sessions-error');
const sessionsList = document.querySelector('#sessions-list');

let groups = [];
let sessionsRequestGeneration = 0;

function showStatus(element, message, kind = '') {
  element.textContent = message;
  element.className = `status ${kind}`.trim();
  element.hidden = false;
}

async function responseError(response) {
  try {
    const body = await response.json();
    return typeof body.error === 'string' ? body.error : `Request failed (${response.status}).`;
  } catch {
    return `Request failed (${response.status}).`;
  }
}

function localDateTime(value) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function updateSchedulePermission() {
  const group = groups.find((item) => String(item.id) === groupSelect.value);
  const canSchedule = Boolean(group?.is_owner);
  sessionForm.hidden = !canSchedule;
  ownerGuidance.hidden = !group || canSchedule;
}

async function loadSessions(groupId) {
  const generation = ++sessionsRequestGeneration;
  sessionsLoading.hidden = false;
  sessionsEmpty.hidden = true;
  sessionsError.hidden = true;
  sessionsList.replaceChildren();

  try {
    const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/sessions`, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(await responseError(response));
    const sessions = await response.json();
    if (generation !== sessionsRequestGeneration) return;
    sessionsLoading.hidden = true;

    if (sessions.length === 0) {
      const group = groups.find((item) => String(item.id) === String(groupId));
      sessionsEmpty.textContent = group?.is_owner
        ? 'No upcoming sessions for this group yet. Use the form to schedule one.'
        : 'No upcoming sessions for this group yet. Ask the group owner about scheduling one.';
      sessionsEmpty.hidden = false;
      return;
    }

    sessions.forEach((studySession) => {
      const item = document.createElement('li');
      item.className = 'group-card';
      const title = document.createElement('h3');
      title.textContent = studySession.title;
      const details = document.createElement('p');
      const location = studySession.location ? ` · ${studySession.location}` : '';
      details.textContent = `${new Date(studySession.starts_at).toLocaleString()} – ${new Date(studySession.ends_at).toLocaleString()}${location}`;
      item.append(title, details);

      if (studySession.can_modify) {
        const actions = document.createElement('div');
        actions.className = 'actions';
        const editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.textContent = 'Edit session';
        editButton.setAttribute('aria-label', `Edit session: ${studySession.title}`);
        editButton.addEventListener('click', () => beginEdit(studySession));

        const cancelButton = document.createElement('button');
        cancelButton.type = 'button';
        cancelButton.textContent = 'Cancel session';
        cancelButton.setAttribute('aria-label', `Cancel session: ${studySession.title}`);
        cancelButton.addEventListener('click', () => cancelSession(studySession, cancelButton));
        actions.append(editButton, cancelButton);
        item.appendChild(actions);
      }
      sessionsList.appendChild(item);
    });
  } catch (error) {
    if (generation !== sessionsRequestGeneration) return;
    sessionsLoading.hidden = true;
    const message = error instanceof TypeError ? '' : error.message;
    showStatus(sessionsError, message || 'Sessions could not be loaded. Please try again.', 'error-box');
  }
}

function beginEdit(studySession) {
  sessionForm.dataset.sessionId = String(studySession.id);
  sessionForm.elements.title.value = studySession.title;
  sessionForm.elements.location.value = studySession.location || '';
  sessionForm.elements.startsAt.value = localDateTime(studySession.starts_at);
  sessionForm.elements.endsAt.value = localDateTime(studySession.ends_at);
  sessionFormTitle.textContent = 'Edit study session';
  sessionSubmit.textContent = 'Save changes';
  editCancel.hidden = false;
  sessionStatus.textContent = 'Editing this session.';
  sessionForm.elements.title.focus();
}

function stopEditing() {
  delete sessionForm.dataset.sessionId;
  sessionForm.reset();
  sessionFormTitle.textContent = 'Schedule a study session';
  sessionSubmit.textContent = 'Schedule session';
  editCancel.hidden = true;
}

async function cancelSession(studySession, button) {
  button.disabled = true;
  button.textContent = 'Cancelling session…';
  const originalLabel = button.getAttribute('aria-label');
  button.setAttribute('aria-label', button.textContent);
  showStatus(sessionStatus, button.textContent);
  try {
    const response = await fetch(`/api/sessions/${encodeURIComponent(studySession.id)}`, {
      method: 'DELETE',
      headers: { 'X-StudySync-Request': '1' },
    });
    if (!response.ok) throw new Error(await responseError(response));
    showStatus(sessionStatus, 'Session cancelled.', 'success');
    await loadSessions(groupSelect.value);
  } catch (error) {
    showStatus(sessionStatus, (error instanceof TypeError ? '' : error.message) || 'Unable to cancel this session.', 'error-box');
  } finally {
    button.textContent = 'Cancel session';
    button.setAttribute('aria-label', originalLabel);
    button.disabled = false;
  }
}

async function loadGroups() {
  try {
    const response = await fetch('/api/groups', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(await responseError(response));
    groups = (await response.json()).filter((group) => group.is_member);
    groupsLoading.hidden = true;

    if (groups.length === 0) {
      groupsEmpty.hidden = false;
      return;
    }

    groups.forEach((group) => {
      const option = document.createElement('option');
      option.value = String(group.id);
      option.textContent = `${group.name} (${group.course_code})`;
      groupSelect.appendChild(option);
    });
    workspace.hidden = false;
    updateSchedulePermission();
    await loadSessions(groupSelect.value);
  } catch (error) {
    groupsLoading.hidden = true;
    showStatus(groupsError, (error instanceof TypeError ? '' : error.message) || 'Your study groups could not be loaded. Please try again.', 'error-box');
  }
}

groupSelect.addEventListener('change', async () => {
  stopEditing();
  updateSchedulePermission();
  await loadSessions(groupSelect.value);
});

editCancel.addEventListener('click', stopEditing);

sessionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(sessionForm);
  const startsAt = new Date(String(formData.get('startsAt') || ''));
  const endsAt = new Date(String(formData.get('endsAt') || ''));
  if (Number.isNaN(startsAt.valueOf()) || Number.isNaN(endsAt.valueOf())) {
    showStatus(sessionStatus, 'Choose a valid start and end time.', 'error-box');
    return;
  }

  const sessionId = sessionForm.dataset.sessionId;
  const url = sessionId
    ? `/api/sessions/${encodeURIComponent(sessionId)}`
    : `/api/groups/${encodeURIComponent(groupSelect.value)}/sessions`;
  const method = sessionId ? 'PATCH' : 'POST';
  sessionSubmit.disabled = true;
  sessionSubmit.textContent = sessionId ? 'Saving changes…' : 'Scheduling session…';
  showStatus(sessionStatus, sessionId ? 'Saving session changes…' : 'Scheduling session…');
  try {
    const response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        title: String(formData.get('title') || '').trim(),
        location: String(formData.get('location') || '').trim(),
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
      }),
    });
    if (!response.ok) throw new Error(await responseError(response));
    stopEditing();
    showStatus(sessionStatus, sessionId ? 'Session updated.' : 'Session scheduled.', 'success');
    await loadSessions(groupSelect.value);
  } catch (error) {
    showStatus(sessionStatus, (error instanceof TypeError ? '' : error.message) || 'Unable to save the session. Please try again.', 'error-box');
  } finally {
    sessionSubmit.textContent = sessionForm.dataset.sessionId ? 'Save changes' : 'Schedule session';
    sessionSubmit.disabled = false;
  }
});

loadGroups();
