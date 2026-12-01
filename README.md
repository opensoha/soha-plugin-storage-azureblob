# Azure Blob Storage for Soha

[简体中文](./README-cn.md)

This plugin uses the Microsoft Azure SDK for Go to connect Soha to an existing Azure Blob Storage container. It uses Soha’s standard storage connection form and implements streaming upload, full and ranged downloads, ETag validation, prefix paging, and exact-key deletion.

## Configure a connection

Install and enable a signed `opensoha.azure-blob` release on a Soha host that supports local executable storage drivers. Add a storage connection and choose **Azure Blob Storage**.

| Field | Value |
| --- | --- |
| Container | Name of an existing container. |
| Storage account | Azure storage account name. |
| Object prefix | Optional scope within the container. Soha sends a slash-terminated prefix to the driver. |
| Endpoint | Leave blank for public Azure. The driver uses `https://<account>.blob.core.windows.net`. |
| Container SAS token | Select a Soha secret reference containing the query string of a container SAS (`sr=c`). |

Grant the SAS read, create, write, delete, and list permissions for the selected container. Use a short expiry and HTTPS-only SAS on Azure. The token may begin with `?`. **Test Connection** checks list and delete authorization before creating a unique probe in the configured scope. It verifies the uploaded bytes in three 64 KiB chunks and deletes the probe by ETag. [Microsoft container SAS documentation](https://learn.microsoft.com/en-us/rest/api/storageservices/create-service-sas)

For local development, use account `devstoreaccount1`, a dedicated Azurite container, an HTTP-enabled container SAS, and `http://127.0.0.1:10000/devstoreaccount1` or an equivalent literal IPv6 loopback URL and port. Run Azurite on the plugin host. Older Azurite builds may need `--skipApiVersionCheck` to accept the SDK’s service API version. [Microsoft Azurite documentation](https://learn.microsoft.com/en-us/azure/storage/common/storage-install-azurite)

List cursors expire after 15 minutes or a plugin restart. Start enumeration again if a cursor expires. Exact-key deletion uses Azure’s normal delete operation, so the container’s configured retention rules still apply.

## Build and test

Use Go 1.27.4 and the author tools from the unified Soha plugin template.

```sh
(cd backend && GOWORK=off go test -mod=readonly ./...)
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python plugin.py build --ui-sdk ../soha/plugin-sdk/ui --platform linux/amd64 --platform linux/arm64
```

The driver uses the published Contracts SDK v0.2.3. The Go module can be built independently with the public Go proxy and checksum database.

The build embeds the plugin identity and records the asset sizes and digests in the manifest. Follow the [Soha plugin template release instructions](https://github.com/opensoha/soha-plugin-template#sign-and-verify-a-release) to commit the generated manifest, sign the exact assets, and verify them with a trusted publisher key.

Licensed under [Apache-2.0](./LICENSE).

## Storage diagnostics in v0.2.0

The diagnostics panel runs in Soha's opaque `sandbox="allow-scripts"` iframe. It follows the host's language, light/dark mode, canvas, accent, and corner radius. Reopen the panel from the host when asked to refresh after an upgrade. This gives the new document its own activation.

The host binds the panel to an authorized storage connection and allows these two actions. Resolve credentials and recheck permissions, plugin version, and binding identity in the host for every call.

| Action | Request from the panel | Authorized backend operation and response |
| --- | --- | --- |
| `storage.testConnection` | `null` | Call the bound driver's `TestConnection`. Return `{"status":"succeeded"}` after it lists the container scope, writes a temporary blob, verifies three 64 KiB chunks from an ETag-guarded read, and removes the blob. A failure does not establish whether the container is unreachable or whether a later check failed. |
| `storage.listPrefix` | `{"prefix":"reports/","limit":100}` | Call the bound driver's `ListPrefix` with an empty cursor, capped at 100 results. Return `{"count":<number of keys>,"hasMore":<whether there is a next cursor>}`. The panel receives a count and continuation flag and displays the first page only. |

Both operations use the existing `object-storage/v1` subprocess protocol. The host supplies the binding, settings, and SAS. Serve the verified assets with CORS for the frame's opaque origin; requests for these static files use no credentials. The SDK's action bridge keeps SAS tokens, provider errors, object names and cursors in the host. This checkout provides the page and backend operations. The embedding Web or Wails host must wire the authorized action callbacks.

Run the page tests with `npm --prefix web test`. The build command above uses the matching Pack 04-A SDK checkout. If you have that SDK installed in `web/node_modules`, the `--ui-sdk` option is unnecessary.

The checked-in manifest is the source manifest. The build sets the executable runtime and records the hashes for both Linux backends and `web.tar.gz`. Sign only after generating and committing that manifest with the release's current artifacts.
