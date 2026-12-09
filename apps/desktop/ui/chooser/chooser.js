// Offline first-run chooser (also reached from the app menu and Settings to switch): "Use on this
// computer" or "Connect to my server". The address is checked by the shell (`test_server`: it
// normalises the address, refuses an untrusted certificate and asks /api/health), never by this
// page. `withGlobalTauri` is off, so the IPC entry point is the internal one.
(function () {
  'use strict';
  var internals = window.__TAURI_INTERNALS__;
  var invoke = internals && internals.invoke ? internals.invoke.bind(internals) : null;
  var local = document.getElementById('local');
  var connect = document.getElementById('connect');
  var cancel = document.getElementById('cancel');
  var url = document.getElementById('url');
  var note = document.getElementById('note');
  if (!invoke) {
    show('This window cannot talk to the app.', 'error');
    return;
  }

  // Set after a check that came back with warnings: the next click confirms it.
  var checked = null;

  function show(text, kind) {
    note.textContent = text;
    note.className = 'note' + (kind ? ' ' + kind : '');
    note.hidden = !text;
  }
  function busy(on) {
    local.disabled = on;
    connect.disabled = on;
    url.disabled = on;
    // A disabled field loses the focus: give it back, so Enter keeps working.
    if (!on) url.focus();
  }
  function reset() {
    checked = null;
    connect.textContent = 'Connect';
  }

  function choose(mode, address) {
    busy(true);
    return invoke('choose_mode', { mode: mode, url: address }).catch(function (e) {
      show(String(e), 'error');
      busy(false);
    });
  }

  local.addEventListener('click', function () {
    show('', '');
    choose('local', null);
  });

  url.addEventListener('input', function () {
    if (checked) show('', '');
    reset();
  });
  url.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') connect.click();
  });

  connect.addEventListener('click', function () {
    if (checked) {
      choose('remote', checked.url);
      return;
    }
    show('Checking the server…', '');
    busy(true);
    invoke('test_server', { url: url.value })
      .then(function (r) {
        if (!r.warnings || r.warnings.length === 0) {
          return choose('remote', r.url);
        }
        checked = r;
        url.value = r.url;
        connect.textContent = 'Connect anyway';
        show(r.warnings.join('\n\n'), 'warn');
        busy(false);
      })
      .catch(function (e) {
        show(String(e), 'error');
        busy(false);
      });
  });

  cancel.addEventListener('click', function () {
    invoke('cancel_chooser').catch(function (e) {
      show(String(e), 'error');
    });
  });

  invoke('get_chooser_state')
    .then(function (s) {
      if (s.serverUrl) url.value = s.serverUrl;
      cancel.hidden = !s.canCancel;
    })
    .catch(function () {});
})();
