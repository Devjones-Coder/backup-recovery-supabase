/* global clearTimeout, document, fetch, window */

const viewToPath = {
  overview: "/dashboard",
  settings: "/dashboard/settings",
  logs: "/dashboard/logs"
};

const state = {
  summary: null,
  logs: [],
  activeView: "overview",
  toastTimer: undefined,
  liveTimer: undefined
};

const elements = {
  navButtons: [...document.querySelectorAll("[data-nav]")],
  sections: [...document.querySelectorAll("[data-view]")],
  statusPill: document.getElementById("status-pill"),
  nextBackupValue: document.getElementById("next-backup-value"),
  nextBackupCopy: document.getElementById("next-backup-copy"),
  averageDumpValue: document.getElementById("average-dump-value"),
  averageDumpCopy: document.getElementById("average-dump-copy"),
  retentionValue: document.getElementById("retention-value"),
  retentionCopy: document.getElementById("retention-copy"),
  windowValue: document.getElementById("window-value"),
  windowCopy: document.getElementById("window-copy"),
  modeValue: document.getElementById("mode-value"),
  modeCopy: document.getElementById("mode-copy"),
  lastResultValue: document.getElementById("last-result-value"),
  lastResultCopy: document.getElementById("last-result-copy"),
  lastDumpValue: document.getElementById("last-dump-value"),
  lastDumpCopy: document.getElementById("last-dump-copy"),
  lastRestoreValue: document.getElementById("last-restore-value"),
  lastRestoreCopy: document.getElementById("last-restore-copy"),
  backupsTableBody: document.getElementById("backups-table-body"),
  backupsEmpty: document.getElementById("backups-empty"),
  recentEvents: document.getElementById("recent-events"),
  eventsEmpty: document.getElementById("events-empty"),
  logsTableBody: document.getElementById("logs-table-body"),
  logsEmpty: document.getElementById("logs-empty"),
  settingsForm: document.getElementById("settings-form"),
  backupIntervalHours: document.getElementById("backup-interval-hours"),
  maxBackups: document.getElementById("max-backups"),
  sourceDatabaseUrl: document.getElementById("source-database-url"),
  targetDatabaseUrl: document.getElementById("target-database-url"),
  backupWindowStart: document.getElementById("backup-window-start"),
  backupWindowEnd: document.getElementById("backup-window-end"),
  toast: document.getElementById("toast")
};

function getCurrentView() {
  if (window.location.pathname.endsWith("/settings")) {
    return "settings";
  }

  if (window.location.pathname.endsWith("/logs")) {
    return "logs";
  }

  return "overview";
}

function formatDate(value) {
  if (!value) {
    return "--";
  }

  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "medium"
  }).format(new Date(value));
}

function formatDuration(ms) {
  if (typeof ms !== "number" || Number.isNaN(ms)) {
    return "--";
  }

  if (ms < 1000) {
    return `${ms} ms`;
  }

  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${seconds} s`;
  }

  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${minutes} min ${remainingSeconds}s`;
}

function formatSize(bytes) {
  if (typeof bytes !== "number") {
    return "--";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function windowLabel(settings) {
  if (!settings.backupWindowStart || !settings.backupWindowEnd) {
    return "Sem restricao";
  }

  return `${settings.backupWindowStart} ate ${settings.backupWindowEnd}`;
}

function showToast(message, tone = "default") {
  if (!elements.toast) {
    return;
  }

  clearTimeout(state.toastTimer);
  elements.toast.textContent = message;
  elements.toast.dataset.tone = tone;
  elements.toast.dataset.visible = "true";
  state.toastTimer = window.setTimeout(() => {
    elements.toast.dataset.visible = "false";
  }, 2800);
}

async function api(path, options = {}) {
  const response = await fetch(`/dashboard/api${path}`, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  if (response.status === 401) {
    window.location.assign("/dashboard/login");
    throw new Error("Sessao expirada.");
  }

  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: "Falha inesperada." }));
    throw new Error(body.error || "Falha inesperada.");
  }

  return response.json();
}

async function loadSummary() {
  state.summary = await api("/summary");
  renderSummary();
  scheduleLiveRefresh();
}

async function loadLogs() {
  state.logs = await api("/logs?limit=120");
  renderLogs();
}

function renderSummary() {
  if (!state.summary) {
    return;
  }

  const { status, settings, recentBackups, recentLogs } = state.summary;

  elements.statusPill.textContent = status.mode === "paused" ? "Agenda pausada" : "Agenda ativa";
  elements.statusPill.dataset.mode = status.mode;
  elements.nextBackupValue.textContent = formatDate(status.nextCycleAt);
  elements.nextBackupCopy.textContent = status.nextCycleAt
    ? `Scheduler preparado para ${formatDate(status.nextCycleAt)}.`
    : "Nenhuma execucao programada no momento.";
  elements.averageDumpValue.textContent = formatDuration(status.averageDumpDurationMs);
  elements.averageDumpCopy.textContent =
    "Media calculada a partir dos manifests dos backups mais recentes.";
  elements.retentionValue.textContent = `${status.currentBackups}/${settings.maxBackups}`;
  elements.retentionCopy.textContent = "Arquivos de dump que ainda estao dentro da retencao.";
  elements.windowValue.textContent = windowLabel(settings);
  elements.windowCopy.textContent = settings.backupWindowStart
    ? "Fora dessa faixa, o scheduler empurra a proxima execucao para a janela seguinte."
    : "Sem janela fixa: qualquer horario e valido.";

  elements.modeValue.textContent = status.mode === "paused" ? "Pausado" : "Ativo";
  elements.modeCopy.textContent = status.cycleRunning
    ? `Ciclo em andamento na etapa ${status.currentStage || "desconhecida"}.`
    : "Nenhum ciclo rodando agora.";
  elements.lastResultValue.textContent = status.lastCycleResult || "--";
  elements.lastResultCopy.textContent = status.lastCycleAt
    ? `Ultimo ciclo registrado em ${formatDate(status.lastCycleAt)}.`
    : "Ainda nao houve ciclo concluido.";
  elements.lastDumpValue.textContent = status.lastDumpFilename || "--";
  elements.lastDumpCopy.textContent = status.lastDumpDurationMs
    ? `Duracao do ultimo dump: ${formatDuration(status.lastDumpDurationMs)}.`
    : "Duracao do ultimo dump ainda indisponivel.";
  elements.lastRestoreValue.textContent = formatDate(status.lastSuccessfulRestoreAt);
  elements.lastRestoreCopy.textContent = status.lastRestoreDurationMs
    ? `Duracao do ultimo restore: ${formatDuration(status.lastRestoreDurationMs)}.`
    : "Nenhum restore validado ainda.";

  elements.backupIntervalHours.value = String(settings.backupIntervalHours);
  elements.maxBackups.value = String(settings.maxBackups);
  elements.sourceDatabaseUrl.value = settings.sourceDatabaseUrl || "";
  elements.targetDatabaseUrl.value = settings.targetDatabaseUrl || "";
  elements.backupWindowStart.value = settings.backupWindowStart || "";
  elements.backupWindowEnd.value = settings.backupWindowEnd || "";

  renderBackups(recentBackups || []);
  renderRecentEvents(recentLogs || []);
}

function renderBackups(backups) {
  elements.backupsTableBody.innerHTML = "";
  elements.backupsEmpty.hidden = backups.length > 0;

  for (const backup of backups) {
    const row = document.createElement("tr");
    const tone = backup.status === "restored" ? "default" : backup.status === "validated" ? "warning" : "danger";
    row.innerHTML = `
      <td>
        <strong>${backup.name}</strong>
        <div class="meta-line">${backup.manifest?.checksum ? `SHA ${backup.manifest.checksum.slice(0, 12)}...` : "Sem manifest checksum."}</div>
      </td>
      <td>${formatDate(backup.createdAt)}</td>
      <td><span class="badge" data-tone="${tone}">${backup.status}</span></td>
      <td>${formatSize(backup.sizeBytes)}</td>
      <td>${formatDuration(backup.manifest?.dumpDurationMs)}</td>
    `;
    elements.backupsTableBody.appendChild(row);
  }
}

function renderRecentEvents(logs) {
  elements.recentEvents.innerHTML = "";
  elements.eventsEmpty.hidden = logs.length > 0;

  for (const log of logs) {
    const card = document.createElement("article");
    card.className = "metric-card";
    card.innerHTML = `
      <span>${log.category}</span>
      <strong>${log.message}</strong>
      <p>${formatDate(log.timestamp)}${log.durationMs ? ` · ${formatDuration(log.durationMs)}` : ""}</p>
    `;
    elements.recentEvents.appendChild(card);
  }
}

function renderLogs() {
  elements.logsTableBody.innerHTML = "";
  elements.logsEmpty.hidden = state.logs.length > 0;

  for (const log of state.logs) {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${formatDate(log.timestamp)}</td>
      <td>${log.level}</td>
      <td>${log.category}</td>
      <td>
        <strong>${log.message}</strong>
        <div class="meta-line">${log.stage}${log.source ? ` · ${log.source}` : ""}</div>
      </td>
      <td>${formatDuration(log.durationMs)}</td>
    `;
    elements.logsTableBody.appendChild(row);
  }
}

function activateView(view, pushState = true) {
  state.activeView = view;

  for (const button of elements.navButtons) {
    button.dataset.active = String(button.dataset.nav === view);
  }

  for (const section of elements.sections) {
    section.dataset.visible = String(section.dataset.view === view);
  }

  if (pushState) {
    window.history.pushState({}, "", viewToPath[view]);
  }

  if (view === "logs" && state.logs.length === 0) {
    void loadLogs().catch((error) => showToast(error.message, "danger"));
  }
}

async function submitSettings(event) {
  event.preventDefault();

  const payload = {
    backupIntervalHours: Number(elements.backupIntervalHours.value),
    maxBackups: Number(elements.maxBackups.value),
    sourceDatabaseUrl: elements.sourceDatabaseUrl.value.trim(),
    targetDatabaseUrl: elements.targetDatabaseUrl.value.trim(),
    backupWindowStart: elements.backupWindowStart.value || null,
    backupWindowEnd: elements.backupWindowEnd.value || null
  };

  const result = await api("/settings", {
    method: "PUT",
    body: JSON.stringify(payload)
  });

  showToast("Configuracoes salvas.");
  state.summary = {
    ...state.summary,
    status: {
      ...state.summary.status,
      nextCycleAt: result.nextCycleAt ?? state.summary.status.nextCycleAt,
      settings: result.settings
    },
    settings: result.settings
  };
  await loadSummary();
}

function scheduleLiveRefresh() {
  if (state.liveTimer) {
    window.clearTimeout(state.liveTimer);
    state.liveTimer = undefined;
  }

  if (!state.summary?.status?.cycleRunning) {
    return;
  }

  state.liveTimer = window.setTimeout(() => {
    void Promise.all([
      loadSummary(),
      state.activeView === "logs" ? loadLogs() : Promise.resolve()
    ]).catch((error) => showToast(error.message, "danger"));
  }, 2000);
}

async function logout() {
  await api("/logout", {
    method: "POST"
  });
  window.location.assign("/dashboard/login");
}

async function triggerAction(path, successMessage) {
  const response = await api(path, {
    method: "POST"
  });

  showToast(successMessage);
  await loadSummary();
  return response;
}

function wireEvents() {
  state.activeView = getCurrentView();
  activateView(state.activeView, false);

  elements.navButtons.forEach((button) => {
    button.addEventListener("click", () => {
      activateView(button.dataset.nav);
    });
  });

  window.addEventListener("popstate", () => {
    activateView(getCurrentView(), false);
  });

  elements.settingsForm?.addEventListener("submit", (event) => {
    void submitSettings(event).catch((error) => showToast(error.message, "danger"));
  });

  document.getElementById("settings-reset-button")?.addEventListener("click", () => {
    if (state.summary) {
      renderSummary();
      showToast("Valores recarregados.");
    }
  });

  document.getElementById("refresh-overview-button")?.addEventListener("click", () => {
    void loadSummary()
      .then(() => showToast("Visao geral atualizada."))
      .catch((error) => showToast(error.message, "danger"));
  });

  document.getElementById("refresh-logs-button")?.addEventListener("click", () => {
    void loadLogs()
      .then(() => showToast("Logs atualizados."))
      .catch((error) => showToast(error.message, "danger"));
  });

  document.getElementById("run-backup-button")?.addEventListener("click", () => {
    void triggerAction("/backup/run", "Backup manual disparado.")
      .catch((error) => showToast(error.message, "danger"));
  });

  document.getElementById("pause-backup-button")?.addEventListener("click", () => {
    void triggerAction("/backup/pause", "Agenda pausada.")
      .catch((error) => showToast(error.message, "danger"));
  });

  document.getElementById("resume-backup-button")?.addEventListener("click", () => {
    void triggerAction("/backup/resume", "Agenda retomada.")
      .catch((error) => showToast(error.message, "danger"));
  });

  document.getElementById("logout-button")?.addEventListener("click", () => {
    void logout().catch((error) => showToast(error.message, "danger"));
  });
}

async function init() {
  wireEvents();
  await loadSummary();

  if (state.activeView === "logs") {
    await loadLogs();
  }
}

void init().catch((error) => {
  showToast(error instanceof Error ? error.message : "Falha ao carregar o painel.", "danger");
});
