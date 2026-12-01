package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/Azure/azure-sdk-for-go/sdk/azcore/streaming"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/blob"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/bloberror"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/blockblob"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/container"
	"github.com/opensoha/soha/contracts/plugins/storagedriver"
)

const (
	probeOwnerField = "soha_probe_owner"
	probeChunkBytes = 64 << 10
	probeChunkCount = 3
)

func (azureDriver) TestConnection(ctx context.Context, binding storagedriver.Binding) error {
	if err := binding.Validate(); err != nil {
		return err
	}
	client, err := connect(binding)
	if err != nil {
		return err
	}
	key := binding.Prefix + "_soha_probe_" + rand.Text()
	if len(key) > storagedriver.MaxKeyBytes {
		return rpcError(storagedriver.CodeInvalidRequest)
	}
	limit := int32(1)
	pager := client.NewListBlobsFlatPager(&container.ListBlobsFlatOptions{Prefix: &binding.Prefix, MaxResults: &limit})
	if _, err := pager.NextPage(ctx); err != nil {
		return providerError(err)
	}
	return runStreamingProbe(ctx, client.NewBlockBlobClient(key), client.NewBlobClient(key))
}

func runStreamingProbe(ctx context.Context, probe *blockblob.Client, reader *blob.Client) (err error) {
	anyETag := azcore.ETag("*")
	ifAbsent := &blob.AccessConditions{
		ModifiedAccessConditions: &blob.ModifiedAccessConditions{IfNoneMatch: &anyETag},
	}
	// Check delete permission without deleting anything. A token without
	// permission to clean up must never create a probe.
	if _, err := probe.Delete(ctx, &blob.DeleteOptions{AccessConditions: ifAbsent}); err != nil &&
		!bloberror.HasCode(err, bloberror.BlobNotFound) {
		return providerError(err)
	}
	owner := rand.Text()
	payload := make([]byte, probeChunkBytes*probeChunkCount)
	rand.Read(payload)
	contentType := "application/octet-stream"
	response, uploadErr := probe.Upload(ctx, streaming.NopCloser(bytes.NewReader(payload)), &blockblob.UploadOptions{
		HTTPHeaders:      &blob.HTTPHeaders{BlobContentType: &contentType},
		Metadata:         map[string]*string{probeOwnerField: &owner},
		AccessConditions: ifAbsent,
	})
	if uploadErr != nil && isRejectedWrite(uploadErr) {
		return providerError(uploadErr)
	}
	// A lost upload response can hide a successful commit. Cleanup only an
	// object whose ETag or ownership metadata proves it is this call's probe.
	defer func() {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		err = errors.Join(err, removeProbe(cleanupCtx, probe, owner, response.ETag))
	}()
	if uploadErr != nil {
		return providerError(uploadErr)
	}
	if response.ETag == nil {
		return rpcError(storagedriver.CodeInternal)
	}
	downloaded, err := download(ctx, reader, response.ETag, nil)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, downloaded.Body.Close()) }()
	if downloaded.ContentLength != int64(len(payload)) {
		return rpcError(storagedriver.CodeInternal)
	}
	return verifyProbe(downloaded.Body, payload)
}

func verifyProbe(body io.Reader, expected []byte) error {
	chunk := make([]byte, probeChunkBytes)
	for offset := 0; offset < len(expected); offset += len(chunk) {
		if _, err := io.ReadFull(body, chunk); err != nil {
			return providerError(err)
		}
		if !bytes.Equal(chunk, expected[offset:offset+len(chunk)]) {
			return rpcError(storagedriver.CodeInternal)
		}
	}
	if _, err := io.ReadFull(body, chunk[:1]); err != io.EOF {
		return rpcError(storagedriver.CodeInternal)
	}
	return nil
}

func isRejectedWrite(err error) bool {
	var response *azcore.ResponseError
	return errors.As(err, &response) && response.StatusCode >= http.StatusBadRequest &&
		response.StatusCode < http.StatusInternalServerError && response.StatusCode != http.StatusRequestTimeout
}

func removeProbe(ctx context.Context, probe *blockblob.Client, owner string, etag *azcore.ETag) error {
	if etag == nil {
		properties, err := probe.GetProperties(ctx, nil)
		if bloberror.HasCode(err, bloberror.BlobNotFound) {
			return nil
		}
		if err != nil {
			return providerError(err)
		}
		if !ownedProbe(properties.Metadata, owner) || properties.ETag == nil {
			return rpcError(storagedriver.CodeBusy)
		}
		etag = properties.ETag
	}
	_, err := probe.Delete(ctx, &blob.DeleteOptions{AccessConditions: ifMatch(etag)})
	if bloberror.HasCode(err, bloberror.BlobNotFound) {
		return nil
	}
	return providerError(err)
}

func ownedProbe(metadata map[string]*string, owner string) bool {
	for key, value := range metadata {
		if strings.EqualFold(key, probeOwnerField) && value != nil && *value == owner {
			return true
		}
	}
	return false
}
