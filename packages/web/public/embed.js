/*
 * Open Artifact embed helper for host pages. Served at {base}/embed.js; no
 * build step. See docs/embedding.md.
 *
 *   <script src="https://oa.example.com/artifacts/embed.js"></script>
 *   <script>
 *     const embed = OpenArtifact.embed({
 *       container: document.getElementById('report'),
 *       url: 'https://oa.example.com/artifacts/embed/<id>?host=acme&chrome=none',
 *       getLaunchToken: () => fetch('/oa/launch-token').then((r) => r.text()),
 *       onEvent: (event) => console.log(event.type, event),
 *     });
 *     embed.setFilters({ 'f:region': 'North' });
 *   </script>
 *
 * Messages go only to the frame's origin (never "*"), and only messages from
 * the frame's own window at that origin are accepted.
 */
/* global window, document, URL */
(function (global) {
  'use strict';

  var MAX_FAILED_LAUNCHES = 3;

  function originOf(url) {
    return new URL(url, global.location.href).origin;
  }

  function embed(options) {
    if (!options || !options.url) throw new Error('OpenArtifact.embed needs a url.');
    var container = typeof options.container === 'string' ? document.querySelector(options.container) : options.container;
    if (!container) throw new Error('OpenArtifact.embed needs a container element.');
    // Where the frame lives: Open Artifact's origin. Messages go only there.
    var frameOrigin = options.hostOrigin || originOf(options.url);
    if (originOf(options.url) !== frameOrigin) throw new Error('hostOrigin must be the origin of url.');
    var onEvent = typeof options.onEvent === 'function' ? options.onEvent : function () {};
    var getLaunchToken = typeof options.getLaunchToken === 'function' ? options.getLaunchToken : null;

    var iframe = document.createElement('iframe');
    iframe.title = options.title || 'Open Artifact';
    iframe.style.width = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';
    iframe.style.height = (options.height || 400) + 'px';
    iframe.setAttribute('allow', 'clipboard-write');

    var ready = false;
    var queue = [];
    var failedLaunches = 0;
    var launching = false;

    function send(message) {
      if (!ready || !iframe.contentWindow) {
        queue.push(message);
        return;
      }
      iframe.contentWindow.postMessage(message, frameOrigin);
    }

    function launch() {
      if (!getLaunchToken || launching) return;
      if (failedLaunches >= MAX_FAILED_LAUNCHES) {
        onEvent({ type: 'oa:error', code: 'launch_gave_up', message: 'Stopped asking for launch tokens after repeated failures.' });
        return;
      }
      launching = true;
      failedLaunches += 1;
      Promise.resolve()
        .then(function () {
          return getLaunchToken();
        })
        .then(function (token) {
          launching = false;
          if (typeof token !== 'string' || !token) throw new Error('getLaunchToken gave no token');
          // The single-use launch token, straight to the frame's origin.
          iframe.contentWindow.postMessage({ type: 'oa:launch', launch_token: token }, frameOrigin);
        })
        .catch(function (error) {
          launching = false;
          onEvent({ type: 'oa:error', code: 'launch_token_failed', message: String((error && error.message) || error) });
        });
    }

    function onMessage(event) {
      if (event.source !== iframe.contentWindow || event.origin !== frameOrigin) return;
      var data = event.data;
      if (!data || typeof data.type !== 'string' || data.type.indexOf('oa:') !== 0) return;
      switch (data.type) {
        case 'oa:ready':
          ready = true;
          if (!data.signedIn) launch();
          while (queue.length) send(queue.shift());
          break;
        case 'oa:signed-in':
          failedLaunches = 0;
          break;
        case 'oa:session-expired':
          launch();
          break;
        case 'oa:resize':
          if (typeof data.height === 'number' && data.height > 0) iframe.style.height = Math.ceil(data.height) + 'px';
          break;
      }
      onEvent(data);
    }

    global.addEventListener('message', onMessage);
    iframe.src = options.url;
    container.appendChild(iframe);

    return {
      iframe: iframe,
      setFilters: function (filters) {
        send({ type: 'oa:set-filters', filters: filters || {} });
      },
      setTheme: function (theme) {
        send({ type: 'oa:set-theme', theme: theme });
      },
      refresh: function () {
        send({ type: 'oa:refresh' });
      },
      destroy: function () {
        global.removeEventListener('message', onMessage);
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      },
    };
  }

  global.OpenArtifact = global.OpenArtifact || {};
  global.OpenArtifact.embed = embed;
})(window);
