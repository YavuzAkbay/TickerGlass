// Offline splash: shows what the shell is doing and, if the background service fails, a way to
// the log folder and a retry. Talks to the shell only through the commands below (no network).
// `withGlobalTauri` is off, so the IPC entry point is the internal one.
(function () {
  'use strict';
  var internals = window.__TAURI_INTERNALS__;
  var invoke = internals && internals.invoke ? internals.invoke.bind(internals) : null;
  var message = document.getElementById('message');
  var logs = document.getElementById('logs');
  var retry = document.getElementById('retry');
  var change = document.getElementById('change');
  var local = document.getElementById('local');
  if (!invoke) {
    message.textContent = 'Starting…';
    return;
  }
  logs.addEventListener('click', function () {
    invoke('show_logs').catch(function (e) {
      message.textContent = 'Could not open the log folder: ' + e;
    });
  });
  retry.addEventListener('click', function () {
    retry.disabled = true;
    invoke('retry_start')
      .catch(function (e) {
        message.textContent = 'Could not start again: ' + e;
      })
      .then(function () {
        retry.disabled = false;
      });
  });
  change.addEventListener('click', function () {
    invoke('open_chooser').catch(function (e) {
      message.textContent = 'Could not open the server choice: ' + e;
    });
  });
  local.addEventListener('click', function () {
    local.disabled = true;
    invoke('use_local_instead')
      .catch(function (e) {
        message.textContent = 'Could not switch: ' + e;
      })
      .then(function () {
        local.disabled = false;
      });
  });
  function render(status) {
    var failed = status.phase === 'failed';
    var remote = status.mode === 'remote';
    document.body.classList.toggle('failed', failed);
    message.textContent = status.message;
    // Local: the log folder (the services are ours). Remote: nothing to log, but the way out.
    logs.hidden = !failed || remote;
    retry.hidden = !failed;
    retry.textContent = remote ? 'Retry' : 'Try again';
    change.hidden = !failed || !remote;
    local.hidden = !failed || !remote;
  }
  function poll() {
    invoke('get_status')
      .then(render)
      .catch(function () {})
      .then(function () {
        setTimeout(poll, 400);
      });
  }
  poll();
})();
