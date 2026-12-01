package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/opensoha/soha/contracts/plugins/storagedriver"
)

func TestInventoryUsesBindingScopeAndBoundedPage(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if query.Get("comp") != "list" || query.Get("prefix") != "test/reports/" ||
			query.Get("marker") != "" || query.Get("maxresults") != "100" {
			t.Error("unexpected prefix inventory query")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/xml")
		_, _ = fmt.Fprint(w, `<EnumerationResults><Blobs><Blob><Name>test/reports/current.json</Name></Blob></Blobs><NextMarker>next</NextMarker></EnumerationResults>`)
	}))
	defer server.Close()
	driver := azureDriver{cursorKey: [32]byte{1}}
	result, err := driver.ListPrefix(t.Context(), storagedriver.ListPrefixRequest{
		Binding: testBinding(server.URL), Prefix: "reports/", Limit: 100,
	})
	if err != nil || len(result.Keys) != 1 || result.Keys[0] != "reports/current.json" || result.NextCursor == "" {
		t.Fatalf("unexpected inventory: %#v, %v", result, err)
	}
}
