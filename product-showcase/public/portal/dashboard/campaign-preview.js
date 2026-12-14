/* Campaign preview controls for the campaign page of Personal links and Public link.
 * Personal links: two buttons ("Open preview" opens the recipient page in a new tab, "Send me a preview" e-mails it to the signed-in member only); a Public link (kind: 'public') has only "Open preview"
 * and, while the campaign is a draft, the hint box "Check it before you go live".
 * The server decides who may use them (redemption.manage) and issues the link; this file only draws and calls:
 *   POST /api/portal/portals/ { action: 'issuePreview' | 'sendPreview', portalId }
 * Text is set with textContent only.
 */
(function (global) {
  'use strict';
  var T = {
    open: 'Open preview \u2197',
    send: 'Send me a preview',
    sending: 'Sending\u2026',
    hintTitle: 'Check it before you go live',
    hintPublic: 'Open the preview to check the request page. Nothing is ordered. When it looks right, click Activate.',
    hint: function (email) {
      return 'Open the preview, or e-mail it to yourself (' + (email || 'your login address') + '). Nothing is ordered and no recipient is e-mailed. When it looks right, click Activate.';
    },
    blocked: 'Your browser blocked the new tab. Allow pop-ups for this site and try again.',
    openFail: 'Could not open the preview.',
    sendFail: 'Could not send the preview e-mail.',
    sent: function (email) { return 'A preview e-mail was sent to ' + email + '.'; },
  };
  var SHOWN_IN = ['DRAFT', 'ACTIVE', 'PAUSED'];

  /* o: { doc, h(tag, attrs, kids), portal, memberEmail, post(body) -> Promise<{ok,data}>, errText(x, fallback), say(text, isError),
   *      busy() -> bool, setBusy(key), render() }
   * Returns { buttons: [element, element], hint: element | null } (both empty when the campaign has no preview). */
  function create(o) {
    var p = o.portal || {};
    if (SHOWN_IN.indexOf(p.status) < 0) return { buttons: [], hint: null };
    var off = o.busy() ? { disabled: true } : null;
    function button(text, cls, fn) {
      var b = o.h('button', Object.assign({ type: 'button', class: 'btn line small ' + cls, text: text }, off || {}));
      b.addEventListener('click', fn);
      return b;
    }
    function openPreview() {
      // The tab is opened inside the click (pop-up blockers), then pointed at the link once the server has made it.
      var win = null;
      try { win = global.open ? global.open('about:blank', '_blank') : null; } catch (e) { win = null; }
      if (!win) { o.say(T.blocked, true); o.render(); return; }
      try { win.opener = null; } catch (e2) { /* the tab is ours and same-origin: nothing else to do */ }
      o.setBusy('preview'); o.render();
      o.post({ action: 'issuePreview', portalId: p.id }).then(function (x) {
        o.setBusy('');
        if (x && x.ok && x.data && /^\/redeem\/\?preview=[a-f0-9]{64}$/.test(String(x.data.previewLink || ''))) {
          win.location.href = global.location.origin + x.data.previewLink;
          o.say('', false);
        } else {
          try { win.close(); } catch (e3) { /* already closed */ }
          o.say(o.errText(x, T.openFail), true);
        }
        o.render();
      });
    }
    function sendPreview() {
      o.setBusy('preview'); o.say('', false); o.render();
      o.post({ action: 'sendPreview', portalId: p.id }).then(function (x) {
        o.setBusy('');
        if (x && x.ok && x.data && x.data.sent) o.say(T.sent(x.data.sentTo || o.memberEmail || 'your address'), false);
        else o.say(o.errText(x, T.sendFail), true);
        o.render();
      });
    }
    var isPublic = o.kind === 'public'; // a Public link has no preview e-mail (the server refuses it)
    var buttons = isPublic ? [button(T.open, 'cp-open', openPreview)] : [button(T.open, 'cp-open', openPreview), button(T.send, 'cp-send', sendPreview)];
    var hint = p.status === 'DRAFT'
      ? o.h('div', { class: 'cp-hint', 'data-state': 'preview-hint', role: 'note' }, [
        o.h('b', { class: 'cp-hint-title', text: T.hintTitle }),
        o.h('span', { class: 'cp-hint-text', text: isPublic ? T.hintPublic : T.hint(o.memberEmail) }),
      ])
      : null;
    return { buttons: buttons, hint: hint };
  }
  global.CyndiCampaignPreview = { create: create, text: T };
})(typeof window !== 'undefined' ? window : globalThis);
