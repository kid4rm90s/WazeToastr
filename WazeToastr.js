// ==UserScript==
// @name         WazeToastr
// @namespace    https://greasyfork.org/en/users/1087400-kid4rm90s
// @version      2026.12.21.03
// @description  A self-contained, async toastr notification library for WME scripts (WMESDK compatible)
// @author       JustinS83/MapOMatic/kid4rm90s
// @include      /^https:\/\/(www|beta)\.waze\.com\/(?!user\/)(.{2,6}\/)?editor.*$/
// @grant        unsafeWindow
// @run-at       document-end
// ==/UserScript==

// Forked from WazeDev's WazeWrap script to provide a reliable, self-contained notification library.

/**
 * WazeToastr Library (Self-Contained) - Notification system for Waze Map Editor scripts
 *
 * MULTI-SCRIPT SAFETY:
 * - WazeToastr.Repo = 'self-contained' (set immediately, prevents duplicate init)
 * - WazeToastr.Ready = false (during init), then true (when complete)
 * - Other scripts can check WazeToastr.Ready before using WazeToastr.Alerts, etc.
 * - Sandbox-aware: WazeToastr available in both window and unsafeWindow contexts
 *   (Note: consuming scripts using any @grant other than "none" should also include @grant unsafeWindow
 *   to share the single WazeToastr instance across Tampermonkey sandboxes.)
 *
 * WMESDK COMPATIBILITY:
 * - Waits for window.SDK_INITIALIZED promise before calling getWmeSdk()
 * - Obtains an async SDK instance via getWmeSdk({ mode: 'async', ... }) exposed as WazeToastr.SDK
 *   (Note: SDK method calls on WazeToastr.SDK return Promises and must be awaited; consuming scripts
 *   should normally initialize their own getWmeSdk() instance with their own scriptId/scriptName.)
 * - Uses native JSON.parse / JSON.stringify (no jQuery.parseJSON)
 * - Zero external CDN requests (embeds toastr JS, toastr CSS with base64 icons, and native pointer drag)
 * - Native WME bell integration (DOM-only, no fetch/XHR or React Fiber patching) strictly for
 *   script-update-available (ScriptUpdateMonitor) and script-updated (Interface.ShowScriptUpdate) notices
 *
 * Usage:
 * WazeToastr.Alerts.success(scriptName, message);
 * WazeToastr.Alerts.confirm(scriptName, message, okCallback, cancelCallback);
 * const monitor = new WazeToastr.Alerts.ScriptUpdateMonitor(...);
 */

/* global unsafeWindow, getWmeSdk */
/* eslint-disable */

var WazeToastr = (function () {
    'use strict';

    const WT_VERSION = '2026.12.21.03';
    const WT_REPO = 'self-contained';
    const MAX_BOOTSTRAP_TRIES = 1000;
    const BOOTSTRAP_RETRY_MS = 100;
    const MAX_SDK_WAIT_TRIES = 100;
    const SDK_WAIT_MS = 100;
    const BELL_STORAGE_KEY = 'WTBellUpdates';
    const BELL_MAX_ITEMS = 25;
    const BELL_TTL_MS = 15 * 24 * 60 * 60 * 1000;
    const BELL_DETECT_MAX_TRIES = 20;
    const BELL_DETECT_RETRY_MS = 1000;
    const BELL_POPUP_SELECTOR = '[data-tippy-root] .tippy-box[data-theme~="notifications-box"]';
    const ALLOWED_HTML_TAGS = new Set([
        'P', 'BR', 'UL', 'OL', 'LI', 'STRONG', 'B', 'EM', 'I', 'CODE', 'H3', 'H4', 'H5', 'A', 'SPAN',
    ]);

    const isSandboxed = typeof unsafeWindow !== 'undefined' && unsafeWindow !== window;
    const pageWindow = isSandboxed ? unsafeWindow : window;

    // Duplicate-init guard: reuse an existing self-contained (or already-ready) instance
    if (
        pageWindow.WazeToastr &&
        typeof pageWindow.WazeToastr === 'object' &&
        (pageWindow.WazeToastr.Repo === WT_REPO || pageWindow.WazeToastr.Ready === true)
    ) {
        if (isSandboxed) {
            window.WazeToastr = pageWindow.WazeToastr;
        }
        return pageWindow.WazeToastr;
    }

    // Publish immediately (synchronously) before any async work to prevent concurrent duplicate init
    const wt = {
        Repo: WT_REPO,
        Ready: false,
        Version: WT_VERSION,
        isBetaEditor: /beta/.test(location.href),
        SDK: null,
        Alerts: null,
        Interface: null,
    };

    pageWindow.WazeToastr = wt;
    if (isSandboxed) {
        window.WazeToastr = wt;
    }

    let $ = null;
    let wazetoastr = null;
    let wtSettings = null;
    let initStarted = false;

    const TOASTR_CSS = `.toast-title{font-weight:700}.toast-message{-ms-word-wrap:break-word;word-wrap:break-word}.toast-message a,.toast-message label{color:#FFF}.toast-message a:hover{color:#CCC;text-decoration:none}.toast-debug{width:700px!important}.toast-debug>.toast-message{min-height:400px;height:60vh;overflow-y:auto}.toast-close-button{position:relative;right:-.3em;top:-.3em;float:right;font-size:20px;font-weight:700;color:#FFF;-webkit-text-shadow:0 1px 0 #fff;text-shadow:0 1px 0 #fff;opacity:.8;-ms-filter:progid:DXImageTransform.Microsoft.Alpha(Opacity=80);filter:alpha(opacity=80);line-height:1}.toast-close-button:focus,.toast-close-button:hover{color:#000;text-decoration:none;cursor:pointer;opacity:.4;-ms-filter:progid:DXImageTransform.Microsoft.Alpha(Opacity=40);filter:alpha(opacity=40)}.rtl .toast-close-button{left:-.3em;float:left;right:.3em}button.toast-close-button{padding:0;cursor:pointer;background:0 0;border:0;-webkit-appearance:none}.toast-top-center{top:0;right:0;width:100%}.toast-bottom-center{bottom:0;right:0;width:100%}.toast-top-full-width{top:0;right:0;width:100%}.toast-bottom-full-width{bottom:0;right:0;width:100%}.toast-top-center-wide{top:0;right:0;width:100%}.toast-bottom-center-wide{bottom:0;right:0;width:100%}.toast-top-left{top:12px;left:12px}.toast-top-right{top:12px;right:12px}.toast-bottom-right{right:12px;bottom:12px}.toast-bottom-left{bottom:12px;left:12px}.toast-container-wazetoastr{position:absolute;z-index:999999;pointer-events:none}.toast-container-wazetoastr *{-moz-box-sizing:border-box;-webkit-box-sizing:border-box;box-sizing:border-box}.toast-container-wazetoastr>div{position:relative;pointer-events:auto;overflow:hidden;margin:0 0 6px;padding:15px 15px 15px 50px;width:300px;-moz-border-radius:3px;-webkit-border-radius:3px;border-radius:3px;background-position:15px center;background-repeat:no-repeat;-moz-box-shadow:0 0 12px #999;-webkit-box-shadow:0 0 12px #999;box-shadow:0 0 12px #999;color:#FFF;opacity:.8;-ms-filter:progid:DXImageTransform.Microsoft.Alpha(Opacity=80);filter:alpha(opacity=80)}.toast-container-wazetoastr>div.rtl{direction:rtl;padding:15px 50px 15px 15px;background-position:right 15px center}.toast-container-wazetoastr>div:hover{-moz-box-shadow:0 0 12px #000;-webkit-box-shadow:0 0 12px #000;box-shadow:0 0 12px #000;opacity:1;-ms-filter:progid:DXImageTransform.Microsoft.Alpha(Opacity=100);filter:alpha(opacity=100);cursor:pointer}.toast-container-wazetoastr>.toast-info{background-image:url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAGwSURBVEhLtZa9SgNBEMc9sUxxRcoUKSzSWIhXpFMhhYWFhaBg4yPYiWCXZxBLERsLRS3EQkEfwCKdjWJAwSKCgoKCcudv4O5YLrt7EzgXhiU3/4+b2ckmwVjJSpKkQ6wAi4gwhT+z3wRBcEz0yjSseUTrcRyfsHsXmD0AmbHOC9Ii8VImnuXBPglHpQ5wwSVM7sNnTG7Za4JwDdCjxyAiH3nyA2mtaTJufiDZ5dCaqlItILh1NHatfN5skvjx9Z38m69CgzuXmZgVrPIGE763Jx9qKsRozWYw6xOHdER+nn2KkO+Bb+UV5CBN6WC6QtBgbRVozrahAbmm6HtUsgtPC19tFdxXZYBOfkbmFJ1VaHA1VAHjd0pp70oTZzvR+EVrx2Ygfdsq6eu55BHYR8hlcki+n+kERUFG8BrA0BwjeAv2M8WLQBtcy+SD6fNsmnB3AlBLrgTtVW1c2QN4bVWLATaIS60J2Du5y1TiJgjSBvFVZgTmwCU+dAZFoPxGEEs8nyHC9Bwe2GvEJv2WXZb0vjdyFT4Cxk3e/kIqlOGoVLwwPevpYHT+00T+hWwXDf4AJAOUqWcDhbwAAAAASUVORK5CYII=)!important}.toast-container-wazetoastr>.toast-error{background-image:url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAHOSURBVEhLrZa/SgNBEMZzh0WKCClSCKaIYOED+AAKeQQLG8HWztLCImBrYadgIdY+gIKNYkBFSwu7CAoqCgkkoGBI/E28PdbLZmeDLgzZzcx83/zZ2SSXC1j9fr+I1Hq93g2yxH4iwM1vkoBWAdxCmpzTxfkN2RcyZNaHFIkSo10+8kgxkXIURV5HGxTmFuc75B2RfQkpxHG8aAgaAFa0tAHqYFfQ7Iwe2yhODk8+J4C7yAoRTWI3w/4klGRgR4lO7Rpn9+gvMyWp+uxFh8+H+ARlgN1nJuJuQAYvNkEnwGFck18Er4q3egEc/oO+mhLdKgRyhdNFiacC0rlOCbhNVz4H9FnAYgDBvU3QIioZlJFLJtsoHYRDfiZoUyIxqCtRpVlANq0EU4dApjrtgezPFad5S19Wgjkc0hNVnuF4HjVA6C7QrSIbylB+oZe3aHgBsqlNqKYH48jXyJKMuAbiyVJ8KzaB3eRc0pg9VwQ4niFryI68qiOi3AbjwdsfnAtk0bCjTLJKr6mrD9g8iq/S/B81hguOMlQTnVyG40wAcjnmgsCNESDrjme7wfftP4P7SP4N3CJZdvzoNyGq2c/HWOXJGsvVg+RA/k2MC/wN6I2YA2Pt8GkAAAAASUVORK5CYII=)!important}.toast-container-wazetoastr>.toast-success{background-image:url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAADsSURBVEhLY2AYBfQMgf///3P8+/evAIgvA/FsIF+BavYDDWMBGroaSMMBiE8VC7AZDrIFaMFnii3AZTjUgsUUWUDA8OdAH6iQbQEhw4HyGsPEcKBXBIC4ARhex4G4BsjmweU1soIFaGg/WtoFZRIZdEvIMhxkCCjXIVsATV6gFGACs4Rsw0EGgIIH3QJYJgHSARQZDrWAB+jawzgs+Q2UO49D7jnRSRGoEFRILcdmEMWGI0cm0JJ2QpYA1RDvcmzJEWhABhD/pqrL0S0CWuABKgnRki9lLseS7g2AlqwHWQSKH4oKLrILpRGhEQCw2LiRUIa4lwAAAABJRU5ErkJggg==)!important}.toast-container-wazetoastr>.toast-warning{background-image:url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAGYSURBVEhL5ZSvTsNQFMbXZGICMYGYmJhAQIJAICYQPAACiSDB8AiICQQJT4CqQEwgJvYASAQCiZiYmJhAIBATCARJy+9rTsldd8sKu1M0+dLb057v6/lbq/2rK0mS/TRNj9cWNAKPYIJII7gIxCcQ51cvqID+GIEX8ASG4B1bK5gIZFeQfoJdEXOfgX4QAQg7kH2A65yQ87lyxb27sggkAzAuFhbbg1K2kgCkB1bVwyIR9m2L7PRPIhDUIXgGtyKw575yz3lTNs6X4JXnjV+LKM/m3MydnTbtOKIjtz6VhCBq4vSm3ncdrD2lk0VgUXSVKjVDJXJzijW1RQdsU7F77He8u68koNZTz8Oz5yGa6J3H3lZ0xYgXBK2QymlWWA+RWnYhskLBv2vmE+hBMCtbA7KX5drWyRT/2JsqZ2IvfB9Y4bWDNMFbJRFmC9E74SoS0CqulwjkC0+5bpcV1CZ8NMej4pjy0U+doDQsGyo1hzVJttIjhQ7GnBtRFN1UarUlH8F3xict+HY07rEzoUGPlWcjRFRr4/gChZgc3ZL2d8oAAAAASUVORK5CYII=)!important}.toast-container-wazetoastr>.toast-prompt{background-image:url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAABGdBTUEAALGPC/xhBQAAAAlwSFlzAAAOwgAADsIBFShKgAAAABh0RVh0U29mdHdhcmUAcGFpbnQubmV0IDQuMS42/U4J6AAAARJJREFUSEu1k7EOhSAMRR2d3u7k/3+QfoHGqJtxcOP1NkAKViKKNzmpVLmlgJUx5lPUZEnUZERNNBfgnTbHoyYJbzpNEwVdy7IgJIvFCWfcElkahgHhVCg2zzZWBA9fpLS5ky/iCqC10oLndwXGcUSoeXvWdcUgkM0127bx2Aqtx1vZ2gPW1KRWzy3aaI7jQPgR8rzcXl96pApgMt7JFXNO/BvaN1JcoPQNkuICqS7eCIvmQy7ehb0gwX/ARezVeqV93xHYHMgCXIR43Im9rt4cSHNH9nnM84yAeYE5CAaE2gFW1nWd6fuewTMJho6TsUMOrraHbwMhv72NHMRbA+Pk6u4gBzC61XYOarIkarIcpvoDnRHBRUBBxjQAAAAASUVORK5CYII=)!important}.toast-container-wazetoastr>.toast-confirm{background-image:url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAAYdEVYdFNvZnR3YXJlAHBhaW50Lm5ldCA0LjEuNv1OCegAAAG+SURBVEhL7ZQ9S8NQFIYbq1VRFETBbwddXYWCo+Lm7iKik/4CFydRBBGlo4u7v0Khi9hBHNTFX2CHhhZSkzb1uelJ29Q0TRpHH3i5ufec857k5iaJsNRqtZRt2yOumPdJqDcw0DAaRtvo4BsYGyoWi/fkbHA9KCXhEfMl9IZM5r4QM9BjPp9fY6pJeXdInqbw3XEJQblcNmiyKeXBkD+Ock5lNB64qTGx8YcE9QKfpSAy1F6LlT/kJEk6qac3Ye1DraNZNFetVjOVSkWiTTgHFsOo2PlDQgodW5ZlqyIMdTTPZeNY5nK5AeJ3Ku7DpKR1hqT+Uqm0xV1+mqZ5xNxzQtScphnl5kP3BgoSNTSkRllyYK4+OLVVr1x74KnUEwe/6E5QrxmGsYLBJXK2rx2Wg19yJ6hVW7LKWHCcfCD+gqakJBrc+TLFX+LlgXWlJzTDNPzX7KKK2Ntbx60NTC2O5n6hUJhgGt3cBaOruqUXfng7DElJ6x0anNYtPVyg+OYKjPZoknXFl5zVdX1XwvHBdAGlW0XTRQnHB8NztSetsHYm4fhgdiO+Df66wa//zn8DD/itY3jYprSEA0gkfgDQ/HIWcSKxGQAAAABJRU5ErkJggg==)!important}.toast-container-wazetoastr>.toast-debug{background-image:url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAAYdEVYdFNvZnR3YXJlAHBhaW50Lm5ldCA0LjEuNv1OCegAAALKSURBVEhLnZbNa1NBFMWTaimKCq1Y0YqCuBTpRlTUhSBVkBZEbP0XrIpduNL/wL3iui5ERJBacaEQsSAEgwELIqHgokGIiUqb729/5+XmNa8vX/bAYWbuPefOvJl5Lwm0olarDcEjYr1eH4ZBS3WENOj3NX1wyFJ+lMvlSQTfqtXq90qlkqKNEpuytA/SownDn/KJilm6O1jZIJPMYP5BO6eVxuPxvaLyFJsjt0rueigU2u6YtoJcLneYIr8ptkxRB/S/wl/ZbPaQybaOYrE4Ts08T+ABE+SInzDZ1kGhl1bTB3ILJusPeHx7yfasUOhxPp+fYMXHRPqXiD2BKyZz4avBPo5R5Bbid7TrtJ8RjVtaN+ViqVR6Q+5VJpM5gP4gmufwRaFQuGIybeVxedFnaZfQ32ExY9qCPJ0C7XuC9+hH4R+EFxjPEi9oOwT686IN6+jKcBbtZeJr8Aueu7RvYRFmA8lk8iSiUVuIHnEnokVitUaZDRD6KNrQAzwLsVjMfclUkxt43oZekNwDS+Z10WkCVqpd2GH23uAQj2Lo+wmYoJJOp/eb3Q80A3CwSQ7vGq0PnSYQOPxJGrcGHHCKRyIRfRL0HUm30Lc9goqLNvRAHvM65OCXCQed1RPQlbrfJI/82nFtArluh/wBPmipc9t5gnbg3p8ynwfdJsBz1uy9QZFRWDGvi04TECvSDJu9MxDuZnsewU/0+76mxApszxK+h6ph5bxAF0SwCP/CZzDesG+g0wRoV80jb/sPIKc+JTEFpjWmHUGsm+Ci3QRooolEYpd5pmGN8zinsQt02xDqOxKm7/4O67eAeMapBDZPQH9dGpM3dyFMXHUa74HAjGcIChMWckFsBpatoDuBYuCqyVzow0dOT3HaQo03WVfThj6gv8HK1jA/pZ1nrEO9aWkPqBXUgmn/73c6lUrpA6i/NeKIhXsgEPgHYbgVlAQqkpAAAAAASUVORK5CYII=)}.toast-container-wazetoastr.toast-bottom-center>div,.toast-container-wazetoastr.toast-top-center>div{width:300px;margin-left:auto;margin-right:auto}.toast-container-wazetoastr.toast-bottom-full-width>div,.toast-container-wazetoastr.toast-top-full-width>div{width:96%;margin-left:auto;margin-right:auto}.toast-container-wazetoastr.toast-bottom-center-wide>div,.toast-container-wazetoastr.toast-top-center-wide>div{width:500px;margin-left:auto;margin-right:auto}.toast-wazetoastr{background-color:#030303}.toast-success{background-color:#51A351}.toast-error{background-color:#BD362F}.toast-info{background-color:#2F96B4}.toast-warning{background-color:#F89406}.toast-prompt{background-color:#369!important}.toast-confirm,.toast-debug{background-color:#555}.toast-progress{position:absolute;left:0;bottom:0;height:4px;background-color:#000;opacity:.4;-ms-filter:progid:DXImageTransform.Microsoft.Alpha(Opacity=40);filter:alpha(opacity=40)}.toast-ok-btn{margin-right:8px}.toast-prompt-input{width:100%}@media all and (max-width:240px){.toast-container-wazetoastr>div{padding:8px 8px 8px 50px;width:11em}.toast-container-wazetoastr>div.rtl{padding:8px 50px 8px 8px}.toast-container-wazetoastr .toast-close-button{right:-.2em;top:-.2em}.toast-container-wazetoastr .rtl .toast-close-button{left:-.2em;right:.2em}}@media all and (min-width:241px) and (max-width:480px){.toast-container-wazetoastr>div{padding:8px 8px 8px 50px;width:18em}.toast-container-wazetoastr>div.rtl{padding:8px 50px 8px 8px}.toast-container-wazetoastr .toast-close-button{right:-.2em;top:-.2em}.toast-container-wazetoastr .rtl .toast-close-button{left:-.2em;right:.2em}}@media all and (min-width:481px) and (max-width:768px){.toast-container-wazetoastr>div{padding:15px 15px 15px 50px;width:25em}.toast-container-wazetoastr>div.rtl{padding:15px 50px 15px 15px}}`;

    const WT_CSS = [
        '.toast-container-wazetoastr > div {opacity: 0.95;}',
        '.toast-top-center-wide {top: 32px;}',
        '#WTSU-Container { position:relative; background-color:#fbfbfb; width:650px; height:375px; border-radius:8px; padding:20px; box-shadow: 0 22px 84px 0 rgba(87, 99, 125, 0.5); border:1px solid #ededed; }',
        '#WTSU-Close { color:#000000; background-color:#ffffff; border:1px solid #ececec; border-radius:10px; height:25px; width:25px; position: absolute; right:14px; top:10px; cursor:pointer; padding: 5px 0px 0px 5px;}',
        '#WTSU-Container .modal-heading,.WTSU-updates-wrapper { font-family: "Helvetica Neue", Helvetica, "Open Sans", sans-serif; }',
        '.WTSU-updates-wrapper { height:350px; }',
        '#WTSU-script-list { float:left; width:175px; height:100%; padding-right:6px; margin-right:10px; overflow-y: auto; overflow-x: hidden; height:300px; }',
        '.WTSU-script-item { text-decoration: none; min-height:40px; display:flex; text-align: center; justify-content: center; align-items: center; margin:3px 3px 10px 3px; background-color:white; border-radius:8px; box-shadow: rgba(0, 0, 0, 0.4) 0px 1px 1px 0.25px; transition:all 200ms ease-in-out; cursor:pointer;}',
        '.WTSU-script-item:hover { text-decoration: none; }',
        '.WTSU-active { transform: translate3d(5px, 0px, 0px); box-shadow: rgba(0, 0, 0, 0.4) 0px 3px 7px 0px; }',
        '#WTSU-script-update-info { width:auto; background-color:white; height:275px; overflow-y:auto; border-radius:8px; box-shadow: rgba(0, 0, 0, 0.09) 0px 6px 7px 0.09px; padding:15px; position:relative;}',
        '#WTSU-script-update-info div { display: none;}',
        '#WTSU-script-update-info div:target { display: block; }',
        '.WTAlertsHistory { display: block; width:32px; height:32px; background-color: #F89406; position: absolute; top:35px; left:40px; border-radius: 10px; border: 2px solid; box-sizing: border-box; z-index: 1050; cursor: move; touch-action: none; }',
        '.WTAlertsHistory:hover #WTAlertsHistory-list { display:block; }',
        '.WTAlertsHistory > .fa-exclamation-triangle { position: absolute; left:50%; margin-left:-9px; margin-top:8px; pointer-events: none; }',
        '#WTAlertsHistory-list { display:none; position:absolute; top:28px; border:2px solid black; border-radius:10px; background-color:white; padding:4px; overflow-y:auto; max-height: 300px; cursor: auto; user-select: text; touch-action: auto; }',
        '#WTAlertsHistory-list #toast-container-history > div { max-width:500px; min-width:500px; border-radius:10px; }',
        '#WTAlertsHistory-list > #toast-container-history { position:static; }',
        '.wt-bell-item, .wt-bell-details { font-family: inherit; color: var(--content_default, #333333); }',
        '.wt-bell-item.wt-bell-available .notification-icon-circle, .wt-bell-item.wt-bell-available [class*="notificationIconCircle--"] { background-color: #f89406; color: #ffffff; }',
        '.wt-bell-item.wt-bell-updated .notification-icon-circle, .wt-bell-item.wt-bell-updated [class*="notificationIconCircle--"] { background-color: #51a351; color: #ffffff; }',
        '.wt-bell-item:not([class*="notificationItem--"]) { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--hairline, #dadce0); cursor: pointer; color: var(--content_default, #333333); background: var(--background_default, #ffffff); }',
        '.wt-bell-item:not([class*="notificationItem--"]):hover { background: var(--surface_default, #f8f9fa); }',
        '.wt-bell-item:not([class*="notificationItem--"]) .notification-icon-circle { width: 36px; height: 36px; min-width: 36px; border-radius: 50%; display: flex; align-items: center; justify-content: center; }',
        '.wt-bell-item:not([class*="notificationItem--"]) .content { flex: 1; min-width: 0; }',
        '.wt-bell-item wz-h6, .wt-bell-item .title { color: var(--content_p1, #202124); font-family: inherit; }',
        '.wt-bell-item .message, .wt-bell-item [class*="message--"] { color: var(--content_p2, #5f6368); font-family: inherit; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }',
        '.wt-bell-item:not([class*="notificationItem--"]) .message { font-size: 13px; }',
        '.wt-bell-item .timestamp, .wt-bell-item [class*="timestamp--"] { color: var(--content_p2, #5f6368); font-family: inherit; }',
        '.wt-bell-item:not([class*="notificationItem--"]) .timestamp { white-space: nowrap; }',
        '.wt-has-bell-items .notifications-empty-container { display: none !important; }',
        '.wt-bell-details .w-icon-arrow-left { cursor: pointer; color: var(--content_p1, #202124); }',
        '.wt-bell-details:not([class*="notificationContentContainer--"]) { padding: 16px; background: var(--background_default, #ffffff); color: var(--content_default, #333333); }',
        '.wt-bell-details [class*="title--"], .wt-bell-details .title { color: var(--content_p1, #202124); font-family: inherit; }',
        '.wt-bell-details [class*="notificationDetails--"], .wt-bell-details [class*="timestamp--"], .wt-bell-details .timestamp { color: var(--content_p2, #5f6368); font-family: inherit; }',
        '.wt-bell-details [class*="body--"], .wt-bell-details .body { color: var(--content_default, #333333); font-family: inherit; }',
        '.wt-bell-details [class*="body--"] a, .wt-bell-details .body a { color: var(--primary, #0073e6); }',
        '.wt-bell-details [class*="body--"] ul, .wt-bell-details [class*="body--"] ol, .wt-bell-details .body ul, .wt-bell-details .body ol { padding-left: 18px; margin: 6px 0; }',
        '.wt-bell-details [class*="actions--"], .wt-bell-details .actions { display: flex; gap: 8px; flex-wrap: wrap; }',
        '.wt-bell-details a { text-decoration: none; }',
        '#notification-button wz-notification-indicator.wt-bell-counter { position: absolute; top: 0; right: 0; pointer-events: none; }',
        '.wt-bell-dot { position: absolute; top: 0; right: 0; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 999px; background-color: #f89406; color: #fff; font-size: 10px; font-weight: 700; line-height: 16px; text-align: center; pointer-events: none; z-index: 2; }'
    ].join(' ');

    /**
     * Embedded toastr factory (adapted from toastr.min.js v2.1.5).
     * Bypasses AMD/CommonJS/window.jQuery detection so it works reliably inside Tampermonkey sandboxes.
     * @param {Function} e jQuery instance
     * @returns {Object} wazetoastr API
     */
    function createToastr(e) {
      function t(e, t, n) {
        return C({ type: x.error, iconClass: h().iconClasses.error, message: e, optionsOverride: n, title: t });
      }
      function n(t, n) {
        return t || (t = h()), (w = e('#' + t.containerId)), w.length ? w : (n && (w = f(t)), w);
      }
      function o(e, t, n) {
        return C({ type: x.info, iconClass: h().iconClasses.info, message: e, optionsOverride: n, title: t });
      }
      function i(e) {
        O = e;
      }
      function s(e, t, n) {
        return C({ type: x.prompt, iconClass: h().iconClasses.prompt, message: e, optionsOverride: n, title: t });
      }
      function a(e, t, n) {
        return C({ type: x.success, iconClass: h().iconClasses.success, message: e, optionsOverride: n, title: t });
      }
      function r(e, t, n) {
        return C({ type: x.warning, iconClass: h().iconClasses.warning, message: e, optionsOverride: n, title: t });
      }
      function c(e, t) {
        var o = h();
        w || n(o), m(e, o, t) || p(o);
      }
      function l(e, t, n) {
        return C({ type: x.confirm, iconClass: h().iconClasses.confirm, message: e, optionsOverride: n, title: t });
      }
      function u(e, t, n) {
        return console.groupCollapsed('%c' + t, 'background: #252525; color: #e94f64'), console.log(e), console.groupEnd(), C({ type: x.debug, iconClass: h().iconClasses.debug, message: e, optionsOverride: n, title: t });
      }
      function d(t) {
        var o = h();
        return w || n(o), t && 0 === e(':focus', t).length ? void b(t) : void (w.children().length && w.remove());
      }
      function p(t) {
        for (var n = w.children(), o = n.length - 1; o >= 0; o--) m(e(n[o]), t);
      }
      function m(t, n, o) {
        var i = !(!o || !o.force) && o.force;
        return (
          !(!t || (!i && 0 !== e(':focus', t).length)) &&
          (t[n.hideMethod]({
            duration: n.hideDuration,
            easing: n.hideEasing,
            complete: function () {
              b(t);
            },
          }),
          !0)
        );
      }
      function f(t) {
        return (w = e('<div/>').attr('id', t.containerId).addClass(t.positionClass).addClass(t.containerClass)), w.appendTo(e(t.target)), w;
      }
      function g() {
        return {
          tapToDismiss: !0,
          toastClass: 'toast-wazetoastr',
          containerId: 'toast-container-wazetoastr',
          containerClass: 'toast-container-wazetoastr',
          debug: !1,
          showMethod: 'fadeIn',
          showDuration: 300,
          showEasing: 'swing',
          onShown: void 0,
          hideMethod: 'fadeOut',
          hideDuration: 1e3,
          hideEasing: 'swing',
          onHidden: void 0,
          closeMethod: !1,
          closeDuration: !1,
          closeEasing: !1,
          closeOnHover: !0,
          extendedTimeOut: 1e3,
          iconClasses: { confirm: 'toast-confirm', debug: 'toast-debug', error: 'toast-error', info: 'toast-info', prompt: 'toast-prompt', success: 'toast-success', warning: 'toast-warning' },
          iconClass: 'toast-info',
          positionClass: 'toast-top-right',
          timeOut: 5e3,
          titleClass: 'toast-title',
          messageClass: 'toast-message',
          escapeHtml: !1,
          target: 'body',
          closeHtml: '<button type="button">&times;</button>',
          closeClass: 'toast-close-button',
          newestOnTop: !0,
          preventDuplicates: !1,
          progressBar: !1,
          progressClass: 'toast-progress',
          rtl: !1,
          PromptDefaultInput: '',
          ConfirmOkButtonText: 'Ok',
          ConfirmCancelButtonText: 'Cancel',
        };
      }
      function v(e) {
        O && O(e);
      }
      function C(t) {
        function o(e) {
          return null == e && (e = ''), e.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }
        function i() {
          ('prompt' !== t.type && 'confirm' !== t.type) || ((B.tapToDismiss = !1), (B.timeOut = 0), (B.extendedTimeOut = 0), (B.closeButton = !1)),
            'debug' === t.type && ((B.tapToDismiss = !1), (B.timeOut = 0), (B.extendedTimeOut = 0), (B.closeButton = !0));
        }
        function s() {
          l(), d(), p(), m(), f(), g(), C(), O(), u(), a();
        }
        function a() {
          var e = '';
          switch (t.iconClass) {
            case 'toast-success':
            case 'toast-info':
              e = 'polite';
              break;
            default:
              e = 'assertive';
          }
          q.attr('aria-live', e);
        }
        function r(e) {
          B.closeOnHover && q.hover(H, k),
            !B.onclick && B.tapToDismiss && q.click(D),
            B.closeButton &&
              j &&
              j.click(function (e) {
                e.stopPropagation ? e.stopPropagation() : void 0 !== e.cancelBubble && e.cancelBubble !== !0 && (e.cancelBubble = !0), B.onCloseClick && B.onCloseClick(e), D(!0);
              }),
            B.onclick &&
              'prompt' !== B.type &&
              q.click(function (e) {
                B.onclick(e), D();
              }),
            'prompt' === e.type &&
              (S.click(function (e) {
                B.promptOK && B.promptOK(e, A.val()), D(!0);
              }),
              Q.click(function (e) {
                B.promptCancel && B.promptCancel(e), D(!0);
              })),
            'confirm' === e.type &&
              (J.click(function (e) {
                B.confirmOK && B.confirmOK(e), D(!0);
              }),
              L.click(function (e) {
                B.confirmCancel && B.confirmCancel(e), D(!0);
              }));
        }
        function c() {
          q.hide(),
            q[B.showMethod]({ duration: B.showDuration, easing: B.showEasing, complete: B.onShown }),
            B.timeOut > 0 && ((M = setTimeout(D, B.timeOut)), (N.maxHideTime = parseFloat(B.timeOut)), (N.hideEta = new Date().getTime() + N.maxHideTime), B.progressBar && (N.intervalId = setInterval(E, 10)));
        }
        function l() {
          t.iconClass && q.addClass(B.toastClass).addClass(I);
        }
        function u() {
          B.newestOnTop ? w.prepend(q) : w.append(q);
        }
        function d() {
          if (t.title) {
            var e = t.title;
            B.escapeHtml && (e = o(t.title)), z.append(e).addClass(B.titleClass), q.append(z);
          }
        }
        function p() {
          if (t.message) {
            var e = t.message.replace(/\n/g, '<br/>');
            B.escapeHtml && (e = o(t.message)), K.append(e).addClass(B.messageClass), q.append(K);
          }
        }
        function m() {
          if ('prompt' === t.type) {
            F.append(A);
            var n = e('<div/>');
            n.append(S), n.append(Q), F.append(n), q.append(F), A.val(B.PromptDefaultInput);
          }
        }
        function f() {
          if ('confirm' === t.type) {
            var n = e('<div/>');
            n.append(J), n.append(L), G.append(n), q.append(G);
          }
        }
        function g() {
          B.closeButton && (j.addClass(B.closeClass).attr('role', 'button'), q.prepend(j));
        }
        function C() {
          B.progressBar && (P.addClass(B.progressClass), q.prepend(P));
        }
        function O() {
          B.rtl && q.addClass('rtl');
        }
        function x(e, t) {
          if (e.preventDuplicates) {
            if (t.message === T) return !0;
            T = t.message;
          }
          return !1;
        }
        function D(t) {
          var n = t && B.closeMethod !== !1 ? B.closeMethod : B.hideMethod,
            o = t && B.closeDuration !== !1 ? B.closeDuration : B.hideDuration,
            i = t && B.closeEasing !== !1 ? B.closeEasing : B.hideEasing;
          if (!e(':focus', q).length || t)
            return (
              clearTimeout(N.intervalId),
              q[n]({
                duration: o,
                easing: i,
                complete: function () {
                  b(q), clearTimeout(M), B.onHidden && 'hidden' !== R.state && B.onHidden(), (R.state = 'hidden'), (R.endTime = new Date()), v(R);
                },
              })
            );
        }
        function k() {
          (B.timeOut > 0 || B.extendedTimeOut > 0) && ((M = setTimeout(D, B.extendedTimeOut)), (N.maxHideTime = parseFloat(B.extendedTimeOut)), (N.hideEta = new Date().getTime() + N.maxHideTime));
        }
        function H() {
          clearTimeout(M), (N.hideEta = 0), q.stop(!0, !0)[B.showMethod]({ duration: B.showDuration, easing: B.showEasing });
        }
        function E() {
          var e = ((N.hideEta - new Date().getTime()) / N.maxHideTime) * 100;
          P.width(e + '%');
        }
        if (0 !== t.message.length) {
          var B = h(),
            I = t.iconClass || B.iconClass;
          if (('undefined' != typeof t.optionsOverride && ((B = e.extend(B, t.optionsOverride)), (I = t.optionsOverride.iconClass || I)), i(), !x(B, t))) {
            y++, (w = n(B, !0));
            var M = null,
              q = e('<div/>'),
              z = e('<div/>'),
              K = e('<div/>'),
              P = e('<div/>'),
              j = e(B.closeHtml),
              F = e('<div/>'),
              S = e('<button class="btn btn-primary toast-ok-btn">Ok</button>'),
              Q = e('<button class="btn btn-danger">Cancel</button>'),
              A = e('<input type="text" class="toast-prompt-input"/>'),
              G = e('<div/>'),
              J = e('<button class="btn btn-primary toast-ok-btn"></button>');
            J.text(B.ConfirmOkButtonText);
            var L = e('<button class="btn btn-danger"></button>');
            L.text(B.ConfirmCancelButtonText);
            var N = { intervalId: null, hideEta: null, maxHideTime: null },
              R = { toastId: y, state: 'visible', startTime: new Date(), options: B, map: t };
            return s(), c(), r(t), v(R), B.debug && console && console.log(R), q;
          }
        }
      }
      function h() {
        return e.extend({}, g(), D.options);
      }
      function b(e) {
        w || (w = n()), e.is(':visible') || (e.remove(), (e = null), 0 === w.children().length && (w.remove(), (T = void 0)));
      }
      var w,
        O,
        T,
        y = 0,
        x = { confirm: 'confirm', error: 'error', info: 'info', prompt: 'prompt', success: 'success', warning: 'warning', debug: 'debug' },
        D = { clear: c, confirm: l, debug: u, remove: d, error: t, getContainer: n, info: o, options: {}, prompt: s, subscribe: i, success: a, version: '2.1.5', warning: r };
      return D;
    }

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function getJQuery() {
        const candidates = [
            pageWindow.jQuery,
            window.jQuery,
            pageWindow.$,
            window.$,
        ];
        return candidates.find((c) => typeof c === 'function' && c.fn && c.fn.jquery) || null;
    }

    function readJsonSetting(key, defaultValues) {
        try {
            const raw = localStorage.getItem(key);
            const parsed = raw ? JSON.parse(raw) : {};
            return Object.assign({}, defaultValues, parsed && typeof parsed === 'object' ? parsed : {});
        } catch (err) {
            console.warn(`WazeToastr: Error loading "${key}" from localStorage:`, err);
            return Object.assign({}, defaultValues);
        }
    }

    function writeJsonSetting(key, value) {
        try {
            if (typeof localStorage !== 'undefined' && localStorage) {
                localStorage.setItem(key, JSON.stringify(value));
            }
        } catch (err) {
            console.warn(`WazeToastr: Error saving "${key}" to localStorage:`, err);
        }
    }

    function obtainSdk() {
        const getSdk = pageWindow.getWmeSdk || window.getWmeSdk || (typeof getWmeSdk !== 'undefined' ? getWmeSdk : null);
        if (typeof getSdk !== 'function') {
            return null;
        }
        try {
            const instance = getSdk({
                scriptName: 'WazeToastr',
                scriptId: 'wazetoastr',
                mode: 'async',
            });
            console.log('WazeToastr obtained async WMESDK instance');
            return instance;
        } catch (err) {
            console.warn('WazeToastr: Could not obtain SDK, some features may be limited:', err);
            return null;
        }
    }

    /**
     * Async bootstrap: waits for jQuery, WME map containers, and SDK_INITIALIZED (bounded retries).
     */
    async function bootstrap() {
        try {
            let jq = null;
            let tries = 0;
            while (tries < MAX_BOOTSTRAP_TRIES) {
                jq = getJQuery();
                if (jq && jq('#WazeMap').length > 0 && jq('#map').length > 0) {
                    break;
                }
                tries += 1;
                await sleep(BOOTSTRAP_RETRY_MS);
            }

            if (!jq || jq('#WazeMap').length === 0 || jq('#map').length === 0) {
                console.error('WazeToastr: Bootstrap timed out waiting for jQuery and WME map containers.');
                return;
            }

            $ = jq;

            let sdkTries = 0;
            let warnedNoSdk = false;
            let sdkInitPromise = pageWindow.SDK_INITIALIZED || window.SDK_INITIALIZED;
            while (!sdkInitPromise && sdkTries < MAX_SDK_WAIT_TRIES) {
                if (!warnedNoSdk) {
                    warnedNoSdk = true;
                    console.warn('WazeToastr: Waiting for SDK_INITIALIZED...');
                }
                sdkTries += 1;
                await sleep(SDK_WAIT_MS);
                sdkInitPromise = pageWindow.SDK_INITIALIZED || window.SDK_INITIALIZED;
            }

            if (sdkInitPromise && typeof sdkInitPromise.then === 'function') {
                try {
                    await sdkInitPromise;
                } catch (err) {
                    console.error('WazeToastr: SDK_INITIALIZED rejected:', err);
                }
            } else {
                console.warn('WazeToastr: SDK_INITIALIZED not available, proceeding with fallback initialization.');
            }

            await init();
        } catch (err) {
            console.error('WazeToastr: Bootstrap failed:', err);
        }
    }

    /**
     * Initialize WazeToastr library (guarded so it executes at most once).
     */
    async function init() {
        if (initStarted) return;
        initStarted = true;

        try {
            console.log('WazeToastr initializing...');

            wt.Version = WT_VERSION;
            wt.isBetaEditor = /beta/.test(location.href);
            wt.SDK = obtainSdk();

            loadSettings();
            injectCSS();
            initializeScriptUpdateInterface();
            initializeToastr();
            initBell();

            wt.Alerts = new Alerts();
            wt.Interface = new Interface();

            wt.Ready = true;

            console.log(`WazeToastr v${WT_VERSION} loaded (self-contained)`);
        } catch (err) {
            console.error('WazeToastr: Initialization failed:', err);
        }
    }

    function loadSettings() {
        wtSettings = readJsonSetting('WazeToastrSettings', { editorPIN: '' });
    }

    function injectCSS() {
        if (document.getElementById('wazetoastr-styles')) return;
        const styleEl = document.createElement('style');
        styleEl.id = 'wazetoastr-styles';
        styleEl.type = 'text/css';
        styleEl.textContent = `${TOASTR_CSS}\n${WT_CSS}`;
        (document.head || document.documentElement).appendChild(styleEl);
    }

    /**
     * Native pointer-event dragging for the alert history icon (replaces jQuery UI draggable).
     */
    function makeHistoryDraggable(historyEl, listEl, mapEl, onDragEnd) {
        if (!historyEl) return;

        let dragging = false;
        let pointerId = null;
        let startX = 0;
        let startY = 0;
        let startLeft = 0;
        let startTop = 0;

        function updateListAlignment() {
            if (!listEl || !mapEl) return;
            const windowWidth = mapEl.clientWidth;
            const panelWidth = listEl.offsetWidth || parseFloat(getComputedStyle(listEl).width) || 500;
            const historyLeft = historyEl.offsetLeft;
            const historyWidth = historyEl.offsetWidth;
            if (panelWidth + historyLeft > windowWidth) {
                listEl.style.left = `${Math.abs(windowWidth - (historyLeft + historyWidth) - panelWidth) * -1}px`;
            } else {
                listEl.style.left = 'auto';
            }
        }

        historyEl.addEventListener('pointerdown', (e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            if (listEl && listEl.contains(e.target)) return;

            const parsedLeft = parseFloat(historyEl.style.left);
            const parsedTop = parseFloat(historyEl.style.top);
            dragging = true;
            pointerId = e.pointerId;
            startX = e.clientX;
            startY = e.clientY;
            startLeft = Number.isFinite(parsedLeft) ? parsedLeft : historyEl.offsetLeft;
            startTop = Number.isFinite(parsedTop) ? parsedTop : historyEl.offsetTop;

            if (typeof historyEl.setPointerCapture === 'function') {
                try {
                    historyEl.setPointerCapture(pointerId);
                } catch (_) {
                    // Pointer capture may fail in synthetic or detached contexts
                }
            }
            e.preventDefault();
        });

        historyEl.addEventListener('pointermove', (e) => {
            if (!dragging || e.pointerId !== pointerId) return;
            historyEl.style.left = `${startLeft + (e.clientX - startX)}px`;
            historyEl.style.top = `${startTop + (e.clientY - startY)}px`;
        });

        function stopDragging(e) {
            if (!dragging || (e.pointerId !== undefined && e.pointerId !== pointerId)) return;
            dragging = false;
            if (typeof historyEl.releasePointerCapture === 'function' && pointerId !== null) {
                try {
                    historyEl.releasePointerCapture(pointerId);
                } catch (_) {
                    // Ignore if pointer was already released
                }
            }
            pointerId = null;

            updateListAlignment();

            if (typeof onDragEnd === 'function') {
                onDragEnd(historyEl.offsetLeft, historyEl.offsetTop);
            }
        }

        historyEl.addEventListener('pointerup', stopDragging);
        historyEl.addEventListener('pointercancel', stopDragging);
    }

    /**
     * Initialize embedded toastr notification system and draggable history panel.
     */
    function initializeToastr() {
        const toastrSettings = readJsonSetting('WTToastr', {
            historyLeftLoc: 35,
            historyTopLoc: 40,
        });

        wazetoastr = createToastr($);
        if (!pageWindow.wazetoastr) {
            pageWindow.wazetoastr = wazetoastr;
        }

        wazetoastr.options = {
            target: '#map',
            timeOut: 6000,
            positionClass: 'toast-top-center-wide',
            closeOnHover: false,
            closeDuration: 0,
            showDuration: 0,
            closeButton: true,
            progressBar: true,
        };

        if ($('.WTAlertsHistory').length > 0) return;

        $('#WazeMap').append(
            '<div class="WTAlertsHistory" title="Script Alert History">' +
                '<i class="fa fa-exclamation-triangle fa-lg"></i>' +
                '<div id="WTAlertsHistory-list">' +
                    '<div id="toast-container-history" class="toast-container-wazetoastr"></div>' +
                '</div>' +
            '</div>'
        );

        const $history = $('.WTAlertsHistory');
        $history.css({
            left: `${toastrSettings.historyLeftLoc}px`,
            top: `${toastrSettings.historyTopLoc}px`,
        });

        const historyEl = $history[0];
        const listEl = document.getElementById('WTAlertsHistory-list');
        const mapEl = document.getElementById('map');

        makeHistoryDraggable(historyEl, listEl, mapEl, (left, top) => {
            toastrSettings.historyLeftLoc = left;
            toastrSettings.historyTopLoc = top;
            writeJsonSetting('WTToastr', {
                historyLeftLoc: toastrSettings.historyLeftLoc,
                historyTopLoc: toastrSettings.historyTopLoc,
            });
        });
    }

    /**
     * Native WME bell notification support (DOM-only) for script updates only.
     */
    const bellState = {
        items: [],
        dismissedAvailable: {},
        started: false,
        bodyObserver: null,
        buttonObserver: null,
        observedButton: null,
        observedBoxes: typeof WeakSet !== 'undefined' ? new WeakSet() : null,
        indicatorObserver: null,
        observedIndicator: null,
        lastNativeCounterClass: '',
        nativeDetailsClasses: null,
        readingClass: 'readingNotification--VCY3Y',
        nativeCount: 0,
        lastWrittenCount: null,
        isUpdatingCounter: false,
        renderTimer: null,
        detectTimer: null,
        detectTries: 0,
    };

    function slugifyScriptName(name) {
        return (
            String(name || 'script')
                .toLowerCase()
                .replace(/[^a-z0-9_-]+/g, '-')
                .replace(/^-+|-+$/g, '') || 'script'
        );
    }

    function safeHttpUrl(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string') return '';
        try {
            const parsed = new URL(rawUrl, location.href);
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                return parsed.href;
            }
        } catch (_) {
            // Invalid URL
        }
        return '';
    }

    function plainTextPreview(html) {
        if (!html || typeof html !== 'string') return '';
        if (typeof DOMParser !== 'undefined') {
            try {
                const doc = new DOMParser().parseFromString(html, 'text/html');
                return (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
            } catch (_) {
                // Fall back to tag stripping below
            }
        }
        return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function buildSanitizedFragment(html) {
        const frag = document.createDocumentFragment();
        if (!html || typeof html !== 'string') return frag;

        if (typeof DOMParser === 'undefined') {
            frag.appendChild(document.createTextNode(plainTextPreview(html)));
            return frag;
        }

        let doc;
        try {
            doc = new DOMParser().parseFromString(html, 'text/html');
        } catch (_) {
            frag.appendChild(document.createTextNode(plainTextPreview(html)));
            return frag;
        }

        function appendSafeChildren(srcNode, destNode) {
            Array.from(srcNode.childNodes || []).forEach((child) => {
                if (child.nodeType === 3) {
                    destNode.appendChild(document.createTextNode(child.textContent || ''));
                    return;
                }
                if (child.nodeType !== 1) return;

                const tag = String(child.tagName || '').toUpperCase();
                if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED') {
                    return;
                }
                if (!ALLOWED_HTML_TAGS.has(tag)) {
                    appendSafeChildren(child, destNode);
                    return;
                }

                const cleanEl = document.createElement(tag.toLowerCase());
                if (tag === 'A') {
                    const href = safeHttpUrl(child.getAttribute('href'));
                    if (href) {
                        cleanEl.setAttribute('href', href);
                        cleanEl.setAttribute('target', '_blank');
                        cleanEl.setAttribute('rel', 'noopener noreferrer');
                    }
                }
                appendSafeChildren(child, cleanEl);
                destNode.appendChild(cleanEl);
            });
        }

        appendSafeChildren(doc.body || doc, frag);
        return frag;
    }

    function formatRelativeTime(timestamp) {
        const diffSec = Math.max(0, Math.floor((Date.now() - (Number(timestamp) || Date.now())) / 1000));
        if (diffSec < 60) return 'just now';
        const diffMin = Math.floor(diffSec / 60);
        if (diffMin < 60) return `${diffMin}m ago`;
        const diffHr = Math.floor(diffMin / 60);
        if (diffHr < 24) return `${diffHr}h ago`;
        const diffDay = Math.floor(diffHr / 24);
        return `${diffDay}d ago`;
    }

    function normalizeBellState(raw) {
        const now = Date.now();
        const items = Array.isArray(raw?.items) ? raw.items : [];
        const dismissedAvailable =
            raw?.dismissedAvailable && typeof raw.dismissedAvailable === 'object' && !Array.isArray(raw.dismissedAvailable)
                ? Object.assign({}, raw.dismissedAvailable)
                : {};

        const validItems = items
            .filter((item) => item && item.id && item.scriptName && now - (Number(item.timestamp) || 0) <= BELL_TTL_MS)
            .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0))
            .slice(0, BELL_MAX_ITEMS);

        return { items: validItems, dismissedAvailable };
    }

    function loadBellState() {
        const loaded = normalizeBellState(readJsonSetting(BELL_STORAGE_KEY, { items: [], dismissedAvailable: {} }));
        bellState.items = loaded.items;
        bellState.dismissedAvailable = loaded.dismissedAvailable;
    }

    function saveBellState() {
        const normalized = normalizeBellState({
            items: bellState.items,
            dismissedAvailable: bellState.dismissedAvailable,
        });
        bellState.items = normalized.items;
        bellState.dismissedAvailable = normalized.dismissedAvailable;
        writeJsonSetting(BELL_STORAGE_KEY, normalized);
    }

    function upsertBellAvailable({ scriptName, version, message, downloadUrl }) {
        loadBellState();
        const slug = slugifyScriptName(scriptName);
        const versionStr = String(version ?? '');
        if (bellState.dismissedAvailable[slug] === versionStr) {
            return;
        }

        const id = `wt-avail:${slug}`;
        const entry = {
            id,
            kind: 'available',
            scriptName: String(scriptName),
            version: versionStr,
            timestamp: Date.now(),
            message: String(message || `Version ${versionStr} is available.`),
            updateHTML: '',
            downloadUrl: safeHttpUrl(downloadUrl),
            greasyforkLink: '',
            forumLink: '',
        };

        bellState.items = [entry, ...bellState.items.filter((item) => item.id !== id)];
        saveBellState();
        scheduleBellRender();
    }

    function upsertBellUpdated({ scriptName, version, updateHTML, greasyforkLink, forumLink }) {
        loadBellState();
        const slug = slugifyScriptName(scriptName);
        const availId = `wt-avail:${slug}`;
        const updatedId = `wt-updated:${slug}`;
        const versionStr = String(version ?? '');

        delete bellState.dismissedAvailable[slug];

        const entry = {
            id: updatedId,
            kind: 'updated',
            scriptName: String(scriptName),
            version: versionStr,
            timestamp: Date.now(),
            message: plainTextPreview(updateHTML) || `Updated to version ${versionStr}.`,
            updateHTML: typeof updateHTML === 'string' ? updateHTML : '',
            downloadUrl: '',
            greasyforkLink: safeHttpUrl(greasyforkLink),
            forumLink: safeHttpUrl(forumLink),
        };

        bellState.items = [
            entry,
            ...bellState.items.filter((item) => item.id !== availId && item.id !== updatedId),
        ];
        saveBellState();
        scheduleBellRender();
    }

    function deleteBellItem(id) {
        loadBellState();
        const target = bellState.items.find((item) => item.id === id);
        if (target && target.kind === 'available') {
            bellState.dismissedAvailable[slugifyScriptName(target.scriptName)] = String(target.version);
        }
        bellState.items = bellState.items.filter((item) => item.id !== id);
        saveBellState();
        scheduleBellRender();
    }

    function initBell() {
        loadBellState();
        if (bellState.started) return;
        bellState.started = true;
        detectBellButton();
    }

    function detectBellButton() {
        clearTimeout(bellState.detectTimer);
        bellState.detectTimer = null;

        const button = document.getElementById('notification-button');
        if (button) {
            if (typeof MutationObserver !== 'undefined') {
                if (!bellState.bodyObserver && document.body) {
                    bellState.bodyObserver = new MutationObserver(() => scheduleBellRender());
                    bellState.bodyObserver.observe(document.body, { childList: true });
                }
                if (bellState.observedButton !== button) {
                    if (bellState.buttonObserver) bellState.buttonObserver.disconnect();
                    bellState.observedButton = button;
                    bellState.buttonObserver = new MutationObserver(() => scheduleBellRender());
                    bellState.buttonObserver.observe(button, { childList: true });
                }
            }
            scheduleBellRender();
            return;
        }

        bellState.detectTries += 1;
        if (bellState.detectTries < BELL_DETECT_MAX_TRIES) {
            bellState.detectTimer = setTimeout(detectBellButton, BELL_DETECT_RETRY_MS);
        }
    }

    function scheduleBellRender() {
        if (bellState.renderTimer) return;
        bellState.renderTimer = setTimeout(() => {
            bellState.renderTimer = null;
            renderBellPopup();
        }, 0);
    }

    function observeNativeIndicator(indicator) {
        if (typeof MutationObserver === 'undefined' || !indicator) return;
        if (bellState.observedIndicator === indicator) return;

        if (bellState.indicatorObserver) {
            bellState.indicatorObserver.disconnect();
        }
        // Reset lastWrittenCount when switching indicator nodes (e.g. wt-bell-counter -> native counter--*)
        bellState.lastWrittenCount = null;
        bellState.observedIndicator = indicator;
        bellState.nativeCount = Number(indicator.getAttribute('value')) || 0;

        bellState.indicatorObserver = new MutationObserver(() => {
            if (bellState.isUpdatingCounter) return;
            const val = Number(indicator.getAttribute('value')) || 0;
            if (val !== bellState.lastWrittenCount) {
                bellState.nativeCount = val;
                updateBellCounter();
            }
        });
        bellState.indicatorObserver.observe(indicator, { attributes: true, attributeFilter: ['value'] });
    }

    function setIndicatorValue(indicator, count) {
        const nextVal = String(count);
        bellState.isUpdatingCounter = true;
        try {
            if (indicator.getAttribute('value') !== nextVal) {
                indicator.setAttribute('value', nextVal);
            }
            if ('value' in indicator && String(indicator.value) !== nextVal) {
                indicator.value = nextVal;
            }
            bellState.lastWrittenCount = count;
        } finally {
            bellState.isUpdatingCounter = false;
        }
    }

    function updateBellCounter() {
        const button = document.getElementById('notification-button');
        if (!button) return;

        const wtCount = bellState.items.length;
        const hasWasCounter = Boolean(button.querySelector('.was-counter'));
        const ownIndicator = button.querySelector('wz-notification-indicator.wt-bell-counter');
        const existingDot = button.querySelector('.wt-bell-dot');

        // Coexist cleanly with WME-Alert-System DOM fallback without fighting over the shared indicator
        if (hasWasCounter) {
            if (ownIndicator) {
                ownIndicator.remove();
                bellState.observedIndicator = null;
                bellState.lastWrittenCount = null;
            }
            if (wtCount > 0) {
                const dot = existingDot || document.createElement('span');
                dot.className = 'wt-bell-dot';
                dot.textContent = String(wtCount);
                dot.setAttribute('title', `${wtCount} script update notification${wtCount === 1 ? '' : 's'}`);
                if (!existingDot) button.appendChild(dot);
            } else if (existingDot) {
                existingDot.remove();
            }
            return;
        }

        if (existingDot) {
            existingDot.remove();
        }

        const nativeIndicator = button.querySelector('wz-notification-indicator:not(.wt-bell-counter)');
        if (nativeIndicator) {
            if (nativeIndicator.className) {
                bellState.lastNativeCounterClass = nativeIndicator.className;
            }
            if (ownIndicator) {
                ownIndicator.remove();
                if (bellState.observedIndicator === ownIndicator) {
                    bellState.observedIndicator = null;
                    bellState.lastWrittenCount = null;
                }
            }
            observeNativeIndicator(nativeIndicator);
            const total = bellState.nativeCount + wtCount;
            if (wtCount > 0 || bellState.lastWrittenCount !== null) {
                setIndicatorValue(nativeIndicator, total);
            }
            return;
        }

        // No native indicator present yet
        bellState.nativeCount = 0;
        if (wtCount > 0) {
            const indicator = ownIndicator || document.createElement('wz-notification-indicator');
            if (!ownIndicator) {
                const baseClass = bellState.lastNativeCounterClass ? `${bellState.lastNativeCounterClass} ` : 'counter ';
                indicator.className = `${baseClass}wt-bell-counter`;
                button.appendChild(indicator);
            }
            setIndicatorValue(indicator, wtCount);
            observeNativeIndicator(indicator);
        } else if (ownIndicator) {
            ownIndicator.remove();
            if (bellState.indicatorObserver) {
                bellState.indicatorObserver.disconnect();
                bellState.indicatorObserver = null;
            }
            bellState.observedIndicator = null;
            bellState.lastWrittenCount = null;
        }
    }

    function createBellActionLink(href, label) {
        const safe = safeHttpUrl(href);
        if (!safe) return null;

        const link = document.createElement('a');
        link.setAttribute('href', safe);
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer');

        const btn = document.createElement('wz-button');
        btn.setAttribute('color', 'secondary');
        btn.setAttribute('size', 'md');
        btn.setAttribute('type', 'button');
        btn.textContent = label;

        link.appendChild(btn);
        return link;
    }

    function formatBellTitle(record) {
        return record.kind === 'available'
            ? `${record.scriptName} v${record.version} available`
            : `${record.scriptName} v${record.version} updated`;
    }

    function captureNativeDetailsClasses(boxContainer) {
        if (!boxContainer) return;
        const classes = String(boxContainer.className || '').split(/\s+/);
        const reading = classes.find((c) => c.startsWith('readingNotification--'));
        if (reading) {
            bellState.readingClass = reading;
        }

        const sample = boxContainer.querySelector('[class*="notificationContentContainer--"]:not(.wt-bell-details)');
        if (!sample) return;

        const textWrap = sample.querySelector('[class*="notificationContentTextContainer--"]');
        const backBtn = sample.querySelector('[class*="backButton--"], .w-icon-arrow-left');
        const title = sample.querySelector('[class*="title--"]');
        const detailsRow = sample.querySelector('[class*="notificationDetails--"]');
        const timestamp = sample.querySelector('[class*="timestamp--"]');
        const body = sample.querySelector('[class*="body--"]');
        const actions = sample.querySelector('[class*="actions--"]');

        bellState.nativeDetailsClasses = {
            container: sample.className || 'notificationContentContainer--KonYe',
            textWrap: textWrap?.className || 'notificationContentTextContainer--AJ8Vc',
            backBtn: backBtn?.className || 'backButton--x5ZS5 w-icon w-icon-arrow-left',
            title: title?.className || 'title--ZM5g4',
            detailsRow: detailsRow?.className || 'notificationDetails--uD9vB',
            timestamp: timestamp?.className || 'timestamp--uAQb2',
            body: body?.className || 'body--Caz_o',
            actions: actions?.className || 'actions--TNH44',
        };
    }

    function toggleBoxClass(boxContainer, className, enabled) {
        if (!boxContainer || !className) return;
        if (boxContainer.classList && typeof boxContainer.classList.toggle === 'function') {
            boxContainer.classList.toggle(className, enabled);
            return;
        }
        const classes = String(boxContainer.className || '').split(/\s+/).filter((c) => c && c !== className);
        if (enabled) classes.push(className);
        boxContainer.className = classes.join(' ');
    }

    function openBellDetails(record, boxContainer) {
        captureNativeDetailsClasses(boxContainer);
        const cls = bellState.nativeDetailsClasses || {
            container: 'notificationContentContainer--KonYe',
            textWrap: 'notificationContentTextContainer--AJ8Vc',
            backBtn: 'backButton--x5ZS5 w-icon w-icon-arrow-left',
            title: 'title--ZM5g4',
            detailsRow: 'notificationDetails--uD9vB',
            timestamp: 'timestamp--uAQb2',
            body: 'body--Caz_o',
            actions: 'actions--TNH44',
        };

        const contentRegion = boxContainer.querySelector('[class*="notificationContentRegion--"]');
        const targetRegion = contentRegion || boxContainer;
        const readingClass = bellState.readingClass || 'readingNotification--VCY3Y';

        // Remove any prior WazeToastr details view before rendering the new one
        Array.from(targetRegion.querySelectorAll('.wt-bell-details')).forEach((el) => el.remove());

        const details = document.createElement('div');
        details.className = `${cls.container} wt-bell-details`;

        const textWrap = document.createElement('div');
        textWrap.className = cls.textWrap;

        const backBtn = document.createElement('i');
        backBtn.className = cls.backBtn.includes('w-icon-arrow-left')
            ? cls.backBtn
            : `${cls.backBtn} w-icon w-icon-arrow-left`;
        backBtn.setAttribute('role', 'button');
        backBtn.setAttribute('title', 'Back');
        textWrap.appendChild(backBtn);

        const titleEl = document.createElement('div');
        titleEl.className = cls.title;
        titleEl.textContent = formatBellTitle(record);
        textWrap.appendChild(titleEl);

        const metaEl = document.createElement('div');
        metaEl.className = cls.detailsRow;
        const timeEl = document.createElement('div');
        timeEl.className = cls.timestamp;
        timeEl.textContent = new Date(record.timestamp).toLocaleDateString(undefined, {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
        });
        metaEl.appendChild(timeEl);
        textWrap.appendChild(metaEl);

        if (record.kind === 'updated' && record.updateHTML) {
            const bodyEl = document.createElement('div');
            bodyEl.className = cls.body;
            bodyEl.appendChild(buildSanitizedFragment(record.updateHTML));
            textWrap.appendChild(bodyEl);
        } else {
            const bodyEl = document.createElement('p');
            bodyEl.className = cls.body;
            bodyEl.textContent = record.message;
            textWrap.appendChild(bodyEl);
        }
        details.appendChild(textWrap);

        const actionsEl = document.createElement('div');
        actionsEl.className = cls.actions;
        if (record.kind === 'available') {
            const updateLink = createBellActionLink(record.downloadUrl, 'Update');
            if (updateLink) actionsEl.appendChild(updateLink);
        } else {
            const gfLink = createBellActionLink(record.greasyforkLink, 'Greasyfork');
            const forumLink = createBellActionLink(record.forumLink, 'Forum');
            if (gfLink) actionsEl.appendChild(gfLink);
            if (forumLink) actionsEl.appendChild(forumLink);
        }
        if (actionsEl.children.length > 0) {
            details.appendChild(actionsEl);
        }

        const hiddenFallback = contentRegion
            ? []
            : Array.from(boxContainer.children || []).filter((child) => !child.hidden);
        hiddenFallback.forEach((child) => {
            child.hidden = true;
        });

        backBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            details.remove();
            if (contentRegion) {
                toggleBoxClass(boxContainer, readingClass, false);
                toggleBoxClass(boxContainer, 'wt-reading-notification', false);
            } else {
                hiddenFallback.forEach((child) => {
                    child.hidden = false;
                });
            }
            scheduleBellRender();
        });

        targetRegion.appendChild(details);
        if (contentRegion) {
            toggleBoxClass(boxContainer, readingClass, true);
            toggleBoxClass(boxContainer, 'wt-reading-notification', true);
        }
    }

    function findBellPopup() {
        const tippy = document.querySelector(BELL_POPUP_SELECTOR);
        if (tippy) return tippy;
        const container = document.querySelector('[class*="notificationsBoxContainer--"]');
        if (!container) return null;
        return (typeof container.closest === 'function' ? container.closest('.tippy-box') : null) || container.parentElement || container;
    }

    function extractNativeBellClasses(boxContainer) {
        const sample =
            boxContainer.querySelector('[class*="notificationItem--"]:not(.wt-bell-item)') ||
            boxContainer.querySelector('.notification-item:not(.wt-bell-item)');
        if (!sample) return null;

        const iconCircle = sample.querySelector('[class*="notificationIconCircle--"], .notification-icon-circle');
        const contentWrap = sample.querySelector('[class*="content--"], .content');
        const message = sample.querySelector('[class*="message--"], .message');
        const timestamp = sample.querySelector('[class*="timestamp--"], .timestamp');
        const deleteBtn = sample.querySelector(
            '[data-testid="notification-item-delete-button"], [class*="deleteButton--"], .delete-button'
        );

        return {
            item: sample.className || '',
            iconCircle: iconCircle?.className || '',
            content: contentWrap?.className || '',
            message: message?.className || '',
            timestamp: timestamp?.className || '',
            deleteBtn: deleteBtn?.className || '',
        };
    }

    function toggleBoxHasItemsClass(boxContainer, hasItems) {
        if (!boxContainer) return;
        if (boxContainer.classList && typeof boxContainer.classList.toggle === 'function') {
            boxContainer.classList.toggle('wt-has-bell-items', hasItems);
            return;
        }
        const classes = String(boxContainer.className || '').split(/\s+/).filter((c) => c && c !== 'wt-has-bell-items');
        if (hasItems) classes.push('wt-has-bell-items');
        boxContainer.className = classes.join(' ');
    }

    function createBellNotificationItem(record, hostContainer, nativeClasses) {
        const item = document.createElement('div');
        const kindClass = record.kind === 'available' ? 'wt-bell-available' : 'wt-bell-updated';
        const modeTag = nativeClasses ? 'native' : 'fallback';
        item.className = nativeClasses
            ? `${nativeClasses.item} wt-bell-item ${kindClass}`
            : `notification-item item-type-notification wt-bell-item ${kindClass}`;
        item.setAttribute('data-wt-bell-id', record.id);
        item.setAttribute('data-wt-bell-sig', `${record.id}:${record.version}:${record.timestamp}:${modeTag}`);

        const iconCircle = document.createElement('div');
        iconCircle.className = nativeClasses?.iconCircle || 'notification-icon-circle';
        const icon = document.createElement('i');
        icon.className = 'w-icon w-icon-bell';
        iconCircle.appendChild(icon);

        const bodyWrap = document.createElement('div');
        bodyWrap.className = nativeClasses?.content || 'content';
        const title = document.createElement('wz-h6');
        if (!nativeClasses) title.className = 'title';
        title.textContent = formatBellTitle(record);
        const msg = document.createElement('div');
        msg.className = nativeClasses?.message || 'message';
        msg.textContent = record.message;
        bodyWrap.appendChild(title);
        bodyWrap.appendChild(msg);

        const timestamp = document.createElement('wz-caption');
        timestamp.className = nativeClasses?.timestamp || 'timestamp';
        timestamp.textContent = formatRelativeTime(record.timestamp);

        const delBtn = document.createElement('wz-button');
        delBtn.className = nativeClasses?.deleteBtn ? `${nativeClasses.deleteBtn} wt-bell-delete` : 'delete-button wt-bell-delete';
        delBtn.setAttribute('color', 'secondary');
        delBtn.setAttribute('size', 'md');
        delBtn.setAttribute('alarming', '');
        delBtn.setAttribute('type', 'button');
        const trash = document.createElement('i');
        trash.className = 'w-icon w-icon-trash';
        delBtn.appendChild(trash);

        delBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            item.remove();
            deleteBellItem(record.id);
        });

        item.addEventListener('click', () => openBellDetails(record, hostContainer));

        item.appendChild(iconCircle);
        item.appendChild(bodyWrap);
        item.appendChild(timestamp);
        item.appendChild(delBtn);

        return item;
    }

    function renderBellPopup() {
        updateBellCounter();

        const box = findBellPopup();
        if (!box) return;

        if (typeof MutationObserver !== 'undefined' && bellState.observedBoxes && !bellState.observedBoxes.has(box)) {
            bellState.observedBoxes.add(box);
            new MutationObserver(() => scheduleBellRender()).observe(box, { childList: true, subtree: true });
        }

        const content = box.querySelector('.tippy-content') || box;
        const boxContainer =
            content.querySelector('[class*="notificationsBoxContainer--"], .notifications-box-container') || content;
        captureNativeDetailsClasses(boxContainer);
        const contentRegion = content.querySelector('[class*="notificationContentRegion--"]');
        const hasDetailsOpen = Boolean(
            content.querySelector('.wt-bell-details') ||
                content.querySelector('.notification-content-container') ||
                (contentRegion && contentRegion.children && contentRegion.children.length > 0)
        );
        if (hasDetailsOpen) {
            return;
        }

        const nativeClasses = extractNativeBellClasses(boxContainer);
        const modeTag = nativeClasses ? 'native' : 'fallback';
        const existingItems = Array.from(content.querySelectorAll('.wt-bell-item'));
        const existingSig = existingItems.map((el) => el.getAttribute('data-wt-bell-sig')).join('|');
        const desiredSig = bellState.items.map((item) => `${item.id}:${item.version}:${item.timestamp}:${modeTag}`).join('|');

        toggleBoxHasItemsClass(boxContainer, bellState.items.length > 0);

        if (existingSig === desiredSig && existingItems.length === bellState.items.length) {
            return;
        }

        existingItems.forEach((el) => el.remove());
        if (bellState.items.length === 0) return;

        const nativeItem =
            boxContainer.querySelector('[class*="notificationItem--"]:not(.wt-bell-item)') ||
            boxContainer.querySelector('.notification-item:not(.wt-bell-item)');
        const list =
            boxContainer.querySelector('[class*="notificationsCollectionRegion--"]') ||
            (nativeItem && nativeItem.parentElement) ||
            boxContainer;

        const fragment = document.createDocumentFragment();
        bellState.items.forEach((record) => fragment.appendChild(createBellNotificationItem(record, boxContainer, nativeClasses)));

        if (typeof list.prepend === 'function') {
            list.prepend(fragment);
        } else {
            list.insertBefore(fragment, list.firstChild || null);
        }
    }

    /**
     * Initialize the script update notification interface modal.
     */
    function initializeScriptUpdateInterface() {
        if ($('#WTSU-Container').length > 0) return;

        console.log('WazeToastr: Creating script update interface');
        $('#WazeMap').append(
            '<div id="WTSU-Container" class="fa" style="position:fixed; top:20%; left:40%; z-index:1000; display:none;">' +
                '<div id="WTSU-Close" class="fa-close fa-lg"></div>' +
                '<div class="modal-heading">' +
                    '<h2>Script Updates</h2>' +
                    '<h4><span id="WTSU-updateCount">0</span> of your scripts have updates</h4>' +
                '</div>' +
                '<div class="WTSU-updates-wrapper">' +
                    '<div id="WTSU-script-list"></div>' +
                    '<div id="WTSU-script-update-info"></div>' +
                '</div>' +
            '</div>'
        );

        $('#WTSU-Close').on('click', function () {
            $('#WTSU-Container').hide();
        });

        $(document).on('click', '.WTSU-script-item', function () {
            $('.WTSU-script-item').removeClass('WTSU-active');
            $(this).addClass('WTSU-active');
        });
    }

    /**
     * Alerts notification system.
     */
    function Alerts() {
        this.success = function (scriptName, message) {
            const $toast = wazetoastr.success(message, scriptName);
            if ($toast) {
                $($toast).clone().prependTo('#WTAlertsHistory-list > .toast-container-wazetoastr').find('.toast-close-button').remove();
            }
        };

        this.info = function (scriptName, message, disableTimeout, disableClickToClose, timeOut) {
            const options = {};
            if (disableTimeout) {
                options.timeOut = 0;
            } else if (timeOut) {
                options.timeOut = timeOut;
            }

            if (disableClickToClose) {
                options.tapToDismiss = false;
            }

            const $toast = wazetoastr.info(message, scriptName, options);
            if ($toast) {
                $($toast).clone().prependTo('#WTAlertsHistory-list > .toast-container-wazetoastr').find('.toast-close-button').remove();
            }
        };

        this.warning = function (scriptName, message) {
            const $toast = wazetoastr.warning(message, scriptName);
            if ($toast) {
                $($toast).clone().prependTo('#WTAlertsHistory-list > .toast-container-wazetoastr').find('.toast-close-button').remove();
            }
        };

        this.error = function (scriptName, message) {
            const $toast = wazetoastr.error(message, scriptName);
            if ($toast) {
                $($toast).clone().prependTo('#WTAlertsHistory-list > .toast-container-wazetoastr').find('.toast-close-button').remove();
            }
        };

        this.debug = function (scriptName, message) {
            wazetoastr.debug(message, scriptName);
        };

        this.prompt = function (scriptName, message, defaultText = '', okFunction, cancelFunction, inputType = 'text') {
            // Note: wazetoastr.prompt passes (event, inputValue)
            const wrappedOkFunction = (event, inputValue) => {
                let convertedValue = inputValue;

                if (inputType === 'number') {
                    convertedValue = Number(inputValue);
                    if (isNaN(convertedValue)) {
                        this.warning(scriptName, 'Invalid number entered. Please enter a valid number.');
                        return;
                    }
                }

                if (okFunction) okFunction(convertedValue);
            };

            wazetoastr.prompt(message, scriptName, {
                promptOK: wrappedOkFunction,
                promptCancel: cancelFunction,
                PromptDefaultInput: defaultText,
            });
        };

        this.confirm = function (scriptName, message, okFunction, cancelFunction, okBtnText = 'Ok', cancelBtnText = 'Cancel') {
            wazetoastr.confirm(message, scriptName, {
                confirmOK: okFunction,
                confirmCancel: cancelFunction,
                ConfirmOkButtonText: okBtnText,
                ConfirmCancelButtonText: cancelBtnText,
            });
        };

        this.ScriptUpdateMonitor = class {
            #lastVersionChecked = '0';
            #scriptName;
            #currentVersion;
            #downloadUrl;
            #metaUrl;
            #metaRegExp;
            #GM_xmlhttpRequest;
            #intervalChecker = null;

            constructor(scriptName, currentVersion, downloadUrl, GM_xmlhttpRequest, metaUrl = null, metaRegExp = null) {
                this.#scriptName = scriptName;
                this.#currentVersion = currentVersion;
                this.#downloadUrl = downloadUrl;
                this.#GM_xmlhttpRequest = GM_xmlhttpRequest;
                this.#metaUrl = metaUrl;
                this.#metaRegExp = metaRegExp || /@version\s+(.+)/i;
                this.#validateParameters();
            }

            start(intervalHours = 2, checkImmediately = true) {
                if (intervalHours < 1) {
                    throw new Error('Parameter intervalHours must be at least 1');
                }
                if (!this.#intervalChecker) {
                    if (checkImmediately) this.#postAlertIfNewReleaseAvailable();
                    this.#intervalChecker = setInterval(() => this.#postAlertIfNewReleaseAvailable(), intervalHours * 60 * 60 * 1000);
                }
            }

            stop() {
                if (this.#intervalChecker) {
                    clearInterval(this.#intervalChecker);
                    this.#intervalChecker = null;
                }
            }

            #validateParameters() {
                if (this.#metaUrl) {
                    if (!this.#metaRegExp) {
                        throw new Error('metaRegExp must be defined if metaUrl is defined.');
                    }
                    if (!(this.#metaRegExp instanceof RegExp)) {
                        throw new Error('metaRegExp must be a regular expression.');
                    }
                } else {
                    if (!/\.user\.js$/.test(this.#downloadUrl)) {
                        throw new Error(`Invalid downloadUrl parameter. Must end with ".user.js" [${this.#downloadUrl}]`);
                    }
                    this.#metaUrl = this.#downloadUrl.replace(/\.user\.js$/, '.meta.js');
                }
            }

            async #postAlertIfNewReleaseAvailable() {
                let latestVersion;
                try {
                    let tries = 1;
                    const maxTries = 3;
                    while (tries <= maxTries) {
                        latestVersion = await this.#fetchLatestReleaseVersion();
                        if (latestVersion === 503) {
                            if (tries < maxTries) {
                                console.log(`${this.#scriptName}: Checking for latest version again (retry #${tries})`);
                                await sleep(1000);
                            } else {
                                console.error(`${this.#scriptName}: Failed to check latest version #. Too many 503 status codes returned.`);
                            }
                            tries += 1;
                        } else if (latestVersion && latestVersion.status) {
                            console.error(`${this.#scriptName}: Error while checking for latest version.`, latestVersion);
                            return;
                        } else {
                            break;
                        }
                    }
                } catch (ex) {
                    console.error(`${this.#scriptName}: Error while checking for latest version.`, ex);
                    return;
                }
                if (latestVersion && latestVersion !== 503 && latestVersion > this.#currentVersion && latestVersion > (this.#lastVersionChecked || '0')) {
                    this.#lastVersionChecked = latestVersion;
                    this.#clearPreviousAlerts();
                    this.#postNewVersionAlert(latestVersion);
                }
            }

            #postNewVersionAlert(newVersion) {
                const message = `<a href="${this.#downloadUrl}" target="_blank">Version ${newVersion}</a> is available.<br>Update now to get the latest features and fixes.`;
                wt.Alerts.info(this.#scriptName, message, true, false);
                upsertBellAvailable({
                    scriptName: this.#scriptName,
                    version: newVersion,
                    message: `Version ${newVersion} is available. Update now to get the latest features and fixes.`,
                    downloadUrl: this.#downloadUrl,
                });
            }

            #fetchLatestReleaseVersion() {
                const metaUrl = this.#metaUrl;
                const metaRegExp = this.#metaRegExp;
                return new Promise((resolve, reject) => {
                    this.#GM_xmlhttpRequest({
                        nocache: true,
                        revalidate: true,
                        url: metaUrl,
                        onload(res) {
                            if (res.status === 503) {
                                resolve(503);
                            } else if (res.status === 200) {
                                const versionMatch = res.responseText.match(metaRegExp);
                                if (versionMatch?.length !== 2) {
                                    reject(new Error(`Invalid RegExp expression (${metaRegExp}) or version # could not be found at this URL: ${metaUrl}`));
                                    return;
                                }
                                resolve(versionMatch[1]);
                            } else {
                                resolve(res);
                            }
                        },
                        onerror(res) {
                            reject(res);
                        },
                    });
                });
            }

            #clearPreviousAlerts() {
                $('.toast-container-wazetoastr .toast-info:visible').toArray().forEach((elem) => {
                    const $alert = $(elem);
                    const title = $alert.find('.toast-title').text();
                    if (title === this.#scriptName) {
                        const message = $alert.find('.toast-message').text();
                        if (/version .* is available/i.test(message)) {
                            $alert.click();
                        }
                    }
                });
            }
        };
    }

    /**
     * Interface for displaying script update release notes.
     */
    function Interface() {
        this.ShowScriptUpdate = function (scriptName, version, updateHTML, greasyforkLink = '', forumLink = '') {
            const settings = readJsonSetting('WTScriptUpdate', { ScriptUpdateHistory: {} });
            if (!settings.ScriptUpdateHistory || typeof settings.ScriptUpdateHistory !== 'object') {
                settings.ScriptUpdateHistory = {};
            }

            if (updateHTML && updateHTML.length > 0 && (typeof settings.ScriptUpdateHistory[scriptName] === 'undefined' || settings.ScriptUpdateHistory[scriptName] != version)) {
                const currCount = $('.WTSU-script-item').length;
                const divID = (scriptName + ('' + version)).toLowerCase().replace(/[^a-z-_0-9]/g, '');
                $('#WTSU-script-list').append(`<a href="#${divID}" class="WTSU-script-item ${currCount === 0 ? 'WTSU-active' : ''}">${scriptName}</a>`);
                $('#WTSU-updateCount').html((parseInt($('#WTSU-updateCount').html(), 10) || 0) + 1);
                let install = '';
                let forum = '';
                if (greasyforkLink !== '') {
                    install = `<a href="${greasyforkLink}" target="_blank">Greasyfork</a>`;
                }
                if (forumLink !== '') {
                    forum = `<a href="${forumLink}" target="_blank">Forum</a>`;
                }
                let footer = '';
                if (forumLink !== '' || greasyforkLink !== '') {
                    footer = `<span class="WTSUFooter" style="margin-bottom:2px; display:block;">${install}${greasyforkLink !== '' && forumLink !== '' ? ' | ' : ''}${forum}</span>`;
                }
                $('#WTSU-script-update-info').append(`<div id="${divID}"><span><h3>${version}</h3><br>${updateHTML}</span>${footer}</div>`);
                $('#WTSU-Container').show();
                if (currCount === 0) {
                    $('#WTSU-script-list').find('a')[0].click();
                }
                settings.ScriptUpdateHistory[scriptName] = version;
                writeJsonSetting('WTScriptUpdate', { ScriptUpdateHistory: settings.ScriptUpdateHistory });
                upsertBellUpdated({
                    scriptName,
                    version,
                    updateHTML,
                    greasyforkLink,
                    forumLink,
                });
            }
        };
    }

    bootstrap();

    return wt;
})();
