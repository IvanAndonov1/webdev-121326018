const form = document.querySelector('#login-form');
const message = document.querySelector('#login-status');
const submitButton = form.querySelector('button[type="submit"]');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(form);
  submitButton.disabled = true;
  message.className = 'status';
  message.textContent = 'Signing in…';

  try {
    const response = await fetch(form.action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        email: String(formData.get('email') || ''),
        password: String(formData.get('password') || ''),
        next: new URLSearchParams(window.location.search).get('next'),
      }),
    });

    if (!response.ok) {
      let errorMessage = 'Sign-in failed. Check your details and try again.';
      try {
        const result = await response.json();
        if (typeof result.error === 'string') errorMessage = result.error;
      } catch {
        errorMessage = 'Sign-in is unavailable. Please try again.';
      }
      throw new Error(errorMessage);
    }

    message.className = 'status success';
    message.textContent = 'Signed in. Opening your study groups…';
    window.location.assign(response.url);
  } catch (error) {
    message.className = 'status error-box';
    message.textContent = (error instanceof TypeError ? '' : error.message) || 'Sign-in is unavailable. Please try again.';
    submitButton.disabled = false;
  }
});
