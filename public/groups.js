const groupsList = document.querySelector('#groups-list');
const groupForm = document.querySelector('#group-form');
const sessionForm = document.querySelector('#session-form');
const selectedGroup = document.querySelector('#selected-group');
const sessionsList = document.querySelector('#sessions-list');
const sessionStatus = document.querySelector('#session-status');
const sessionsLoading = document.querySelector('#sessions-loading');
const sessionsEmpty = document.querySelector('#sessions-empty');
const sessionsError = document.querySelector('#sessions-error');

function setStatus(element, message, kind = '') {
  element.textContent = message;
  element.className = `status ${kind}`.trim();
}

async function readError(response) {
  try {
    const body = await response.json();
    return body.error || `Request failed (${response.status}).`;
  } catch {
    return `Request failed (${response.status}).`;
  }
}

function renderGroups(groups) {
  if (!groupsList || !selectedGroup) return;
  while (groupsList.firstChild) groupsList.removeChild(groupsList.firstChild);
  while (selectedGroup.firstChild) selectedGroup.removeChild(selectedGroup.firstChild);

  if (!groups.length) {
    const emptyItem = document.createElement('li');
    emptyItem.textContent = 'No study groups yet.';
    groupsList.appendChild(emptyItem);
  }

  groups.forEach((group) => {
    const item = document.createElement('li');
    const meta = document.createElement('div');
    meta.className = 'meta';
    const heading = document.createElement('h3');
    heading.textContent = group.name;
    meta.appendChild(heading);

    if (group.is_owner) {
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.textContent = 'Delete';
      deleteButton.addEventListener('click', async () => {
        const response = await fetch(`/api/groups/${group.id}`, { method: 'DELETE' });
        if (!response.ok) setStatus(sessionStatus, await readError(response), 'error');
        await loadGroups();
      });
      meta.appendChild(deleteButton);
    } else if (!group.is_member) {
      const joinButton = document.createElement('button');
      joinButton.type = 'button';
      joinButton.textContent = 'Join';
      joinButton.addEventListener('click', async () => {
        joinButton.disabled = true;
        const response = await fetch(`/api/groups/${group.id}/join`, { method: 'POST' });
        if (response.ok) setStatus(sessionStatus, `Joined ${group.name}.`, 'success');
        else setStatus(sessionStatus, await readError(response), 'error');
        await loadGroups();
      });
      meta.appendChild(joinButton);
    }

    const description = document.createElement('p');
    description.textContent = group.description || 'No description provided.';
    const membership = document.createElement('small');
    membership.textContent = `${group.member_count || 0}/${group.max_members || 20} members${group.is_member ? ' - Joined' : ''}`;
    item.appendChild(meta);
    item.appendChild(description);
    item.appendChild(membership);
    groupsList.appendChild(item);

    if (group.is_member) {
      const option = document.createElement('option');
      option.value = String(group.id);
      option.textContent = group.name;
      selectedGroup.appendChild(option);
    }
  });

  if (selectedGroup.options.length > 0) {
    loadSessions(selectedGroup.value);
  } else {
    sessionsLoading.hidden = true;
    sessionsEmpty.hidden = false;
    sessionsEmpty.textContent = 'Join a group to view sessions.';
  }
}

async function loadGroups() {
  try {
    const response = await fetch('/api/groups', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(await readError(response));
    renderGroups(await response.json());
  } catch (error) {
    setStatus(sessionStatus, error.message || 'Unable to load groups. Check the backend connection.', 'error');
  }
}

async function loadSessions(groupId) {
  if (!groupId) return;
  sessionsLoading.textContent = 'Loading sessions...';
  sessionsLoading.hidden = false;
  sessionsEmpty.hidden = true;
  sessionsError.hidden = true;
  sessionsList.replaceChildren();

  try {
    const response = await fetch(`/api/groups/${groupId}/sessions`, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(await readError(response));
    const sessions = await response.json();
    sessionsLoading.hidden = true;
    if (!sessions.length) {
      sessionsEmpty.textContent = 'No upcoming sessions.';
      sessionsEmpty.hidden = false;
      return;
    }
    sessions.forEach((session) => {
      const item = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = session.title;
      const details = document.createElement('p');
      details.textContent = `${new Date(session.starts_at).toLocaleString()} - ${new Date(session.ends_at).toLocaleString()}${session.location ? ` · ${session.location}` : ''}`;
      item.appendChild(title);
      item.appendChild(details);

      if (session.can_modify) {
        const actions = document.createElement('div');
        const reschedule = document.createElement('button');
        reschedule.type = 'button';
        reschedule.textContent = 'Reschedule';
        reschedule.addEventListener('click', () => rescheduleSession(session));
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', async () => {
          const cancelResponse = await fetch(`/api/sessions/${session.id}`, { method: 'DELETE' });
          if (!cancelResponse.ok) setStatus(sessionStatus, await readError(cancelResponse), 'error');
          else setStatus(sessionStatus, 'Session cancelled.', 'success');
          await loadSessions(groupId);
        });
        actions.appendChild(reschedule);
        actions.appendChild(cancel);
        item.appendChild(actions);
      }
      sessionsList.appendChild(item);
    });
  } catch (error) {
    sessionsLoading.hidden = true;
    sessionsError.hidden = false;
    sessionsError.textContent = error.message || 'Unable to load sessions. Check the backend connection.';
  }
}

async function rescheduleSession(session) {
  const title = window.prompt('Session topic', session.title);
  if (title === null) return;
  const startValue = window.prompt('Start (ISO, UTC or with offset)', session.starts_at);
  if (startValue === null) return;
  const endValue = window.prompt('End (ISO, UTC or with offset)', session.ends_at);
  if (endValue === null) return;

  const response = await fetch(`/api/sessions/${session.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, startsAt: startValue, endsAt: endValue, location: session.location }),
  });
  if (response.ok) setStatus(sessionStatus, 'Session rescheduled.', 'success');
  else setStatus(sessionStatus, await readError(response), 'error');
  await loadSessions(selectedGroup.value);
}

if (selectedGroup) {
  selectedGroup.addEventListener('change', () => loadSessions(selectedGroup.value));
}

if (sessionForm) {
  sessionForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const formData = new FormData(sessionForm);
    const groupId = String(formData.get('groupId') || '');
    if (!groupId) {
      setStatus(sessionStatus, 'Join a group before scheduling.', 'error');
      return;
    }
    const starts = new Date(String(formData.get('startsAt') || ''));
    const ends = new Date(String(formData.get('endsAt') || ''));
    if (Number.isNaN(starts.valueOf()) || Number.isNaN(ends.valueOf())) {
      setStatus(sessionStatus, 'Choose a valid start and end time.', 'error');
      return;
    }
    const startsAt = starts.toISOString();
    const endsAt = ends.toISOString();
    const response = await fetch(`/api/groups/${groupId}/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: String(formData.get('title') || '').trim(),
        location: String(formData.get('location') || '').trim(),
        startsAt,
        endsAt,
      }),
    });
    if (response.ok) {
      setStatus(sessionStatus, 'Session scheduled.', 'success');
      sessionForm.reset();
      await loadSessions(groupId);
    } else {
      setStatus(sessionStatus, await readError(response), 'error');
    }
  });
}

if (groupForm) {
  groupForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const formData = new FormData(groupForm);
    const response = await fetch('/api/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: String(formData.get('name') || '').trim(),
        description: String(formData.get('description') || '').trim(),
      }),
    });
    if (!response.ok) setStatus(sessionStatus, await readError(response), 'error');
    else setStatus(sessionStatus, 'Group created.', 'success');
    groupForm.reset();
    await loadGroups();
  });
}

const suggestionForm = document.querySelector('#suggestion-form');
const suggestionsOutput = document.querySelector('#suggestions-output');
if (suggestionForm) {
  suggestionForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const formData = new FormData(suggestionForm);
    suggestionsOutput.textContent = 'Loading model suggestions...';
    try {
      const response = await fetch('/api/model/suggestions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: String(formData.get('topic') || '').trim(), goal: 'prepare for study session' }),
      });
      if (!response.ok) throw new Error(await readError(response));
      const result = await response.json();
      suggestionsOutput.replaceChildren();
      const heading = document.createElement('strong');
      heading.textContent = result.fallback ? 'Fallback suggestions:' : 'AI suggestions (may need review):';
      suggestionsOutput.appendChild(heading);
      const list = document.createElement('ul');
      result.suggestions.forEach((suggestion) => {
        const item = document.createElement('li');
        item.textContent = suggestion;
        list.appendChild(item);
      });
      suggestionsOutput.appendChild(list);
    } catch (error) {
      suggestionsOutput.textContent = error.message || 'Suggestions are unavailable. Manual scheduling remains available.';
    }
  });
}

loadGroups();
