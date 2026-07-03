/* global document, fetch, window */

const form = document.getElementById("login-form");
const passwordInput = document.getElementById("password");
const statusElement = document.getElementById("login-status");

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  statusElement.textContent = "Validando acesso...";

  try {
    const response = await fetch("/dashboard/api/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        password: passwordInput.value
      })
    });

    if (!response.ok) {
      const body = await response.json().catch(() => ({ error: "Falha ao entrar." }));
      throw new Error(body.error || "Falha ao entrar.");
    }

    window.location.assign("/dashboard");
  } catch (error) {
    statusElement.textContent = error instanceof Error ? error.message : "Falha ao entrar.";
  }
});
