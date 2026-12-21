// SPDX-License-Identifier: MPL-2.0
/* global ExtensionAPI, Services, Cc, Ci */
const origin = "oauth://schreibhilfe.raymundmedia.de";
const realm = "Schreibunterstuetzung – ChatGPT";
const username = "ChatGPT-Verbindung";

async function findEntry() {
  const manager = Services.logins;
  const logins = manager.searchLoginsAsync
    ? await manager.searchLoginsAsync({origin, httpRealm: realm})
    : manager.findLogins(origin, null, realm);
  return logins.find(login => login.origin === origin && login.httpRealm === realm && login.username === username);
}

this.chatgptVault = class extends ExtensionAPI {
  getAPI(context) {
    if (context.extension.id !== "schreibhilfe@raymundmedia.de") return {};
    return {chatgptVault: {
      read: async () => (await findEntry())?.password ?? "",
      save: async credentials => {
        if (credentials.length > 256_000) throw new Error("Zu viele ChatGPT-Kontodaten.");
        const manager = Services.logins;
        const old = await findEntry();
        if (!credentials) {
          if (old) {
            if (manager.removeLoginAsync) await manager.removeLoginAsync(old);
            else manager.removeLogin(old);
          }
          return;
        }
        const entry = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
        entry.init(origin, null, realm, username, credentials, "", "");
        if (old) {
          if (old.password === credentials) return;
          if (manager.modifyLoginAsync) await manager.modifyLoginAsync(old, entry);
          else manager.modifyLogin(old, entry);
        } else {
          if (manager.addLoginAsync) await manager.addLoginAsync(entry);
          else manager.addLogin(entry);
        }
      }
    }};
  }
};
