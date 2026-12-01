package main

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"

	"github.com/opensoha/soha/contracts/plugins/storagedriver"
)

func TestStreamingProbeUsesConditionalIOAndCleansUp(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		name    string
		corrupt bool
		want    error
	}{
		{name: "verified"},
		{name: "corrupt", corrupt: true, want: rpcError(storagedriver.CodeInternal)},
	} {
		t.Run(tt.name, func(t *testing.T) {
			events := make(chan string, 8)
			var content []byte
			var mu sync.Mutex
			const etag = `"probe-tag"`
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.URL.Query().Get("comp") == "list":
					events <- "list"
					if r.URL.Query().Get("prefix") != "test/" || r.URL.Query().Get("maxresults") != "1" {
						t.Error("probe did not use the binding prefix and bounded listing")
					}
					w.Header().Set("Content-Type", "application/xml")
					_, _ = io.WriteString(w, "<EnumerationResults><Blobs/><NextMarker/></EnumerationResults>")
				case r.Method == http.MethodDelete && r.Header.Get("If-None-Match") == "*":
					events <- "preflight"
					w.Header().Set("x-ms-error-code", "BlobNotFound")
					w.WriteHeader(http.StatusNotFound)
				case r.Method == http.MethodPut:
					events <- "upload"
					if r.Header.Get("If-None-Match") != "*" || r.Header.Get("x-ms-meta-"+probeOwnerField) == "" {
						t.Error("probe upload lacks absence condition or ownership metadata")
					}
					mu.Lock()
					defer mu.Unlock()
					var err error
					content, err = io.ReadAll(r.Body)
					if err != nil || len(content) != probeChunkCount*probeChunkBytes {
						t.Errorf("probe size = %d / %v", len(content), err)
					}
					if tt.corrupt && len(content) > probeChunkBytes {
						content[probeChunkBytes] ^= 0xff
					}
					w.Header().Set("ETag", etag)
					w.WriteHeader(http.StatusCreated)
				case r.Method == http.MethodGet:
					events <- "download"
					if r.Header.Get("If-Match") != etag {
						t.Error("read-back did not pin the probe ETag")
					}
					w.Header().Set("ETag", etag)
					w.Header().Set("Content-Type", "application/octet-stream")
					mu.Lock()
					defer mu.Unlock()
					w.Header().Set("Content-Length", strconv.Itoa(len(content)))
					_, _ = io.Copy(w, bytes.NewReader(content))
				case r.Method == http.MethodDelete && r.Header.Get("If-Match") == etag:
					events <- "cleanup"
					w.WriteHeader(http.StatusAccepted)
				default:
					t.Errorf("unexpected Azure operation %s", r.Method)
					w.WriteHeader(http.StatusBadRequest)
				}
			}))
			defer provider.Close()
			err := (azureDriver{}).TestConnection(t.Context(), testBinding(provider.URL))
			if !errors.Is(err, tt.want) {
				t.Errorf("probe returned %v, want %v", err, tt.want)
			}
			for _, want := range []string{"list", "preflight", "upload", "download", "cleanup"} {
				select {
				case got := <-events:
					if got != want {
						t.Fatalf("operation %s, want %s", got, want)
					}
				default:
					t.Fatalf("operation %s did not run", want)
				}
			}
		})
	}
}
