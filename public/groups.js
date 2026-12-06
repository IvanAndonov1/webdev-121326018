const groupsList = document.querySelector('#groups-list');
const groupsLoading = document.querySelector('#groups-loading');
const groupsEmpty = document.querySelector('#groups-empty');
const groupsError = document.querySelector('#groups-error');
const groupForm = document.querySelector('#group-form');
const groupFormTitle = document.querySelector('#group-form-title');
const groupSubmit = document.querySelector('#group-submit');
const groupEditCancel = document.querySelector('#group-edit-cancel');
const groupStatus = document.querySelector('#group-status');
const courseSelect = document.querySelector('#group-course');
const suggestionForm = document.querySelector('#suggestion-form');
const suggestionSubmit = document.querySelector('#suggestion-submit');
const suggestionsOutput = document.querySelector('#suggestions-output');
const groupGuidance = 'Choose a course and create a group, or join an existing one.';

async function responseError(response) {
  try {
    const body = await response.json();
    return typeof body.error === 'string' ? body.error : `Request failed (${response.status}).`;
  } catch {
    return `Request failed (${response.status}).`;
  }
}

function showStatus(element, message, kind = '') {
  element.textContent = message;
  element.className = `status ${kind}`.trim();
}

function stopEditing() {
  delete groupForm.dataset.groupId;
  groupForm.reset();
  groupFormTitle.textContent = 'Create a study group';
  groupSubmit.textContent = 'Create group';
  groupEditCancel.hidden = true;
  courseSelect.disabled = false;
  courseSelect.value = '';
  groupSubmit.disabled = !courseSelect.value;
  showStatus(groupStatus, groupGuidance);
}

async function loadCourses() {
  try {
    const response = await fetch('/api/courses', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(await responseError(response));
    const courses = await response.json();
    courseSelect.replaceChildren();
    const prompt = document.createElement('option');
    prompt.value = '';
    prompt.textContent = 'Choose a course';
    prompt.disabled = true;
    prompt.selected = true;
    courseSelect.appendChild(prompt);
    courses.forEach((course) => {
      const option = document.createElement('option');
      option.value = String(course.id);
      option.textContent = `${course.code} — ${course.title}`;
      courseSelect.appendChild(option);
    });
    groupSubmit.disabled = true;
    if (!courses.length) return 'No courses are available yet.';
  } catch (error) {
    groupSubmit.disabled = true;
    const prompt = courseSelect.options[0];
    if (prompt) prompt.textContent = 'Courses unavailable';
    return (error instanceof TypeError ? '' : error.message) || 'Courses could not be loaded. Please try again.';
  }
}

function editGroup(group) {
  groupForm.dataset.groupId = String(group.id);
  groupForm.elements.name.value = group.name;
  groupForm.elements.description.value = group.description || '';
  courseSelect.value = String(group.course_id);
  courseSelect.disabled = true;
  groupFormTitle.textContent = 'Edit study group';
  groupSubmit.textContent = 'Save group';
  groupSubmit.disabled = false;
  groupEditCancel.hidden = false;
  groupForm.elements.name.focus();
}

async function removeGroup(group, button) {
  button.disabled = true;
  button.textContent = 'Deleting group…';
  showStatus(groupStatus, button.textContent);
  try {
    const response = await fetch(`/api/groups/${encodeURIComponent(group.id)}`, { method: 'DELETE', headers: { 'X-StudySync-Request': '1' } });
    if (!response.ok) throw new Error(await responseError(response));
    showStatus(groupStatus, `${group.name} was deleted.`, 'success');
    await loadGroups();
  } catch (error) {
    showStatus(groupStatus, (error instanceof TypeError ? '' : error.message) || 'Unable to delete this group.', 'error-box');
  } finally {
    button.textContent = `Delete ${group.name}`;
    button.disabled = false;
  }
}

async function joinGroup(group, button) {
  button.disabled = true;
  button.textContent = 'Joining group…';
  showStatus(groupStatus, button.textContent);
  try {
    const response = await fetch(`/api/groups/${encodeURIComponent(group.id)}/join`, { method: 'POST', headers: { 'X-StudySync-Request': '1' } });
    if (!response.ok) throw new Error(await responseError(response));
    showStatus(groupStatus, `Joined ${group.name}.`, 'success');
    await loadGroups();
  } catch (error) {
    showStatus(groupStatus, (error instanceof TypeError ? '' : error.message) || 'Unable to join this group.', 'error-box');
  } finally {
    button.textContent = `Join ${group.name}`;
    button.disabled = false;
  }
}

function renderGroups(groups) {
  groupsList.replaceChildren();
  groupsEmpty.hidden = groups.length !== 0;
  groups.forEach((group) => {
    const item = document.createElement('li');
    item.className = 'group-card';

    const meta = document.createElement('div');
    meta.className = 'group-meta';
    const heading = document.createElement('h3');
    heading.textContent = group.name;
    const course = document.createElement('span');
    course.className = 'muted';
    course.textContent = `${group.course_code} — ${group.course_title}`;
    meta.append(heading, course);

    const description = document.createElement('p');
    description.textContent = group.description || 'No description provided.';
    const details = document.createElement('p');
    details.className = 'muted';
    details.textContent = `${group.member_count || 0}/${group.max_members || 20} members${group.is_member ? ' · Joined' : ''}`;
    item.append(meta, description, details);

    const actions = document.createElement('div');
    actions.className = 'actions';
    if (group.is_owner) {
      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.textContent = `Edit ${group.name}`;
      editButton.addEventListener('click', () => editGroup(group));
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'secondary-button';
      deleteButton.textContent = `Delete ${group.name}`;
      deleteButton.addEventListener('click', () => removeGroup(group, deleteButton));
      actions.append(editButton, deleteButton);
    } else if (!group.is_member) {
      const joinButton = document.createElement('button');
      joinButton.type = 'button';
      joinButton.textContent = `Join ${group.name}`;
      joinButton.addEventListener('click', () => joinGroup(group, joinButton));
      actions.appendChild(joinButton);
    }
    if (actions.childElementCount) item.appendChild(actions);
    groupsList.appendChild(item);
  });
}

async function loadGroups({ initial = false } = {}) {
  groupsLoading.hidden = initial;
  groupsEmpty.hidden = true;
  groupsError.hidden = true;
  try {
    const response = await fetch('/api/groups', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(await responseError(response));
    renderGroups(await response.json());
    groupsLoading.hidden = true;
  } catch (error) {
    groupsLoading.hidden = true;
    groupsError.textContent = (error instanceof TypeError ? '' : error.message) || 'Study groups could not be loaded. Please try again.';
    groupsError.hidden = false;
  }
}

groupForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(groupForm);
  const groupId = groupForm.dataset.groupId;
  groupSubmit.disabled = true;
  groupSubmit.textContent = groupId ? 'Saving group…' : 'Creating group…';
  showStatus(groupStatus, groupId ? 'Saving group changes…' : 'Creating group…');
  try {
    const response = await fetch(
      groupId ? `/api/groups/${encodeURIComponent(groupId)}` : '/api/groups',
      {
        method: groupId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          name: String(formData.get('name') || '').trim(),
          description: String(formData.get('description') || '').trim(),
          courseId: String(formData.get('courseId') || ''),
        }),
      },
    );
    if (!response.ok) throw new Error(await responseError(response));
    const name = String(formData.get('name') || '').trim();
    stopEditing();
    showStatus(groupStatus, groupId ? `${name} was updated.` : `${name} was created.`, 'success');
    await loadGroups();
  } catch (error) {
    showStatus(groupStatus, (error instanceof TypeError ? '' : error.message) || 'Unable to save the group. Please try again.', 'error-box');
  } finally {
    groupSubmit.textContent = groupForm.dataset.groupId ? 'Save group' : 'Create group';
    groupSubmit.disabled = !groupForm.dataset.groupId && !courseSelect.value;
  }
});

groupEditCancel.addEventListener('click', stopEditing);

courseSelect.addEventListener('change', () => {
  if (!groupForm.dataset.groupId) groupSubmit.disabled = !courseSelect.value;
});

suggestionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(suggestionForm);
  suggestionSubmit.disabled = true;
  suggestionsOutput.textContent = 'Loading model suggestions…';
  try {
    const response = await fetch('/api/model/suggestions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        topic: String(formData.get('topic') || '').trim(),
        goal: 'prepare for study session',
      }),
    });
    if (!response.ok) throw new Error(await responseError(response));
    const result = await response.json();
    suggestionsOutput.replaceChildren();
    const heading = document.createElement('strong');
    heading.textContent = result.fallback
      ? 'Fallback study suggestions:'
      : 'AI suggestions — review these before using them:';
    const list = document.createElement('ul');
    result.suggestions.forEach((suggestion) => {
      const item = document.createElement('li');
      item.textContent = suggestion;
      list.appendChild(item);
    });
    suggestionsOutput.append(heading, list);
  } catch (error) {
    suggestionsOutput.textContent = (error instanceof TypeError ? '' : error.message) || 'Suggestions are unavailable. Manual planning still works.';
  } finally {
    suggestionSubmit.disabled = false;
  }
});

const initialGroupStatus = groupStatus.textContent;
Promise.all([loadCourses(), loadGroups({ initial: true })]).then(([courseError]) => {
  if (groupStatus.textContent === initialGroupStatus) {
    showStatus(groupStatus, courseError || groupGuidance, courseError ? 'error-box' : '');
  }
});
