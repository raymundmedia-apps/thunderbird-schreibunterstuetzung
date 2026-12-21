// SPDX-License-Identifier: MPL-2.0
import {registerAccountMessages} from "./account-background.mjs";

const composeMenu = "revise-draft-selection";

if (browser.menus) {
  browser.menus.create({
    id: composeMenu,
    title: "Mit KI überarbeiten …",
    contexts: ["compose_body"],
    visible: false,
    command: "_execute_compose_action"
  });
  browser.menus.onShown.addListener((info, tab) => {
    if (!info.contexts.includes("compose_body")) return;
    browser.menus.update(composeMenu, {
      visible: tab?.type === "messageCompose" && Boolean(info.selectionText?.trim())
    }).then(() => browser.menus.refresh()).catch(console.error);
  });
}

registerAccountMessages(browser, globalThis.Revision);
