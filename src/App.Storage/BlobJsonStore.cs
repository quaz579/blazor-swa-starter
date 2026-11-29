using System.Text.Json;
using App.Core.Storage;
using App.Storage.Seeding;
using Azure;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Microsoft.Extensions.Logging;

namespace App.Storage;

/// <summary>
/// Stores <typeparamref name="T"/> values as camelCase JSON blobs under
/// <c>{Prefix}/{key}.json</c> in the shared <c>app-data</c> container.
/// To add a second collection (e.g. <c>/api/notes</c>), call
/// <c>services.AddBlobJsonStore&lt;Note&gt;("notes")</c> from the API project's service registration.
/// </summary>
public sealed class BlobJsonStore<T> : IBlobJsonStore<T>, IVersionedBlobJsonStore<T> where T : class
{
    private const string ContainerName = "app-data";

    private static readonly JsonSerializerOptions SerializerOptions = new(JsonSerializerDefaults.Web);

    private readonly BlobContainerClient _containerClient;
    private readonly string _prefix;
    private readonly ILogger<BlobJsonStore<T>> _logger;

    public BlobJsonStore(string connectionString, BlobJsonStoreOptions<T> options, ILogger<BlobJsonStore<T>> logger)
        : this(new BlobServiceClient(connectionString).GetBlobContainerClient(ContainerName), options, logger)
    {
    }

    internal BlobJsonStore(BlobContainerClient containerClient, BlobJsonStoreOptions<T> options, ILogger<BlobJsonStore<T>> logger)
    {
        _containerClient = containerClient;
        _prefix = options.Prefix;
        _logger = logger;
    }

    public async Task<T?> GetAsync(string key, CancellationToken cancellationToken = default)
    {
        var blobClient = _containerClient.GetBlobClient(BlobPathFor(key));

        try
        {
            var download = await blobClient.DownloadContentAsync(cancellationToken);
            return JsonSerializer.Deserialize<T>(download.Value.Content.ToString(), SerializerOptions);
        }
        catch (RequestFailedException ex) when (ex.Status == 404 && ex.ErrorCode is "BlobNotFound" or "ContainerNotFound")
        {
            return null;
        }
    }

    public async Task<Versioned<T>?> GetVersionedAsync(string key, CancellationToken cancellationToken = default)
    {
        var blobClient = _containerClient.GetBlobClient(BlobPathFor(key));

        try
        {
            var download = await blobClient.DownloadContentAsync(cancellationToken);
            var value = JsonSerializer.Deserialize<T>(download.Value.Content.ToString(), SerializerOptions);
            return value is null ? null : new Versioned<T>(value, download.Value.Details.ETag.ToString());
        }
        catch (RequestFailedException ex) when (ex.Status == 404 && ex.ErrorCode is "BlobNotFound" or "ContainerNotFound")
        {
            return null;
        }
    }

    public async Task<VersionedWriteResult> TryCreateAsync(
        string key,
        T value,
        CancellationToken cancellationToken = default)
    {
        var blobPath = BlobPathFor(key);
        return await ResetGate.Shared.WriteAsync<VersionedWriteResult>(async () =>
        {
            await _containerClient.CreateIfNotExistsAsync(PublicAccessType.None, cancellationToken: cancellationToken);
            var blobClient = _containerClient.GetBlobClient(blobPath);
            var json = JsonSerializer.Serialize(value, SerializerOptions);

            try
            {
                var response = await blobClient.UploadAsync(
                    BinaryData.FromString(json),
                    new BlobUploadOptions
                    {
                        Conditions = new BlobRequestConditions { IfNoneMatch = ETag.All }
                    },
                    cancellationToken);
                return new VersionedWriteResult.Success(response.Value.ETag.ToString());
            }
            catch (RequestFailedException exception) when (exception.Status is 409 or 412)
            {
                return VersionedWriteResult.Conflict.Instance;
            }
        }, cancellationToken);
    }

    public async Task<VersionedWriteResult> TryReplaceAsync(
        string key,
        T value,
        string expectedETag,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(expectedETag) || expectedETag == "*")
            throw new ArgumentException("Expected ETag must be a specific, non-empty value.", nameof(expectedETag));
        var blobPath = BlobPathFor(key);
        return await ResetGate.Shared.WriteAsync<VersionedWriteResult>(async () =>
        {
            await _containerClient.CreateIfNotExistsAsync(PublicAccessType.None, cancellationToken: cancellationToken);
            var blobClient = _containerClient.GetBlobClient(blobPath);
            var json = JsonSerializer.Serialize(value, SerializerOptions);

            try
            {
                var response = await blobClient.UploadAsync(
                    BinaryData.FromString(json),
                    new BlobUploadOptions
                    {
                        Conditions = new BlobRequestConditions { IfMatch = new ETag(expectedETag) }
                    },
                    cancellationToken);
                return new VersionedWriteResult.Success(response.Value.ETag.ToString());
            }
            catch (RequestFailedException exception) when (exception.Status is 409 or 412)
            {
                return VersionedWriteResult.Conflict.Instance;
            }
        }, cancellationToken);
    }

    public async Task PutAsync(string key, T value, CancellationToken cancellationToken = default)
    {
        var blobPath = BlobPathFor(key);
        await ResetGate.Shared.WriteAsync(async () =>
        {
            await _containerClient.CreateIfNotExistsAsync(PublicAccessType.None, cancellationToken: cancellationToken);

            var blobClient = _containerClient.GetBlobClient(blobPath);
            var json = JsonSerializer.Serialize(value, SerializerOptions);

            await blobClient.UploadAsync(BinaryData.FromString(json), overwrite: true, cancellationToken: cancellationToken);
            _logger.LogInformation("Stored {Prefix} blob for key {Key}", _prefix, key);
        }, cancellationToken);
    }

    public async Task<IReadOnlyList<string>> ListKeysAsync(string prefix = "", CancellationToken cancellationToken = default)
    {
        var validatedPrefix = ValidatePrefix(prefix);
        if (!await _containerClient.ExistsAsync(cancellationToken)) return Array.Empty<string>();

        var blobPrefix = $"{_prefix}/{validatedPrefix}";
        var keys = new List<string>();

        await foreach (var blobItem in _containerClient.GetBlobsAsync(
            BlobTraits.None,
            BlobStates.None,
            blobPrefix,
            cancellationToken))
        {
            keys.Add(KeyFromBlobPath(blobItem.Name));
        }

        return keys;
    }

    public async Task<bool> DeleteAsync(string key, CancellationToken cancellationToken = default)
    {
        var blobClient = _containerClient.GetBlobClient(BlobPathFor(key));
        return await ResetGate.Shared.WriteAsync(async () =>
        {
            var response = await blobClient.DeleteIfExistsAsync(cancellationToken: cancellationToken);
            return response.Value;
        }, cancellationToken);
    }

    public async Task<int> DeleteOlderThanAsync(
        DateTimeOffset cutoffUtc,
        Func<T, DateTimeOffset> createdAtSelector,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(createdAtSelector);

        var keys = await ListKeysAsync(cancellationToken: cancellationToken);
        var deletedCount = 0;

        foreach (var key in keys)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var versioned = await GetVersionedAsync(key, cancellationToken);
            if (versioned is null || createdAtSelector(versioned.Value) >= cutoffUtc)
                continue;

            try
            {
                var deleted = await ResetGate.Shared.WriteAsync(async () =>
                {
                    var blobClient = _containerClient.GetBlobClient(BlobPathFor(key));
                    var response = await blobClient.DeleteIfExistsAsync(
                        DeleteSnapshotsOption.None,
                        new BlobRequestConditions { IfMatch = new ETag(versioned.ETag) },
                        cancellationToken);
                    return response.Value;
                }, cancellationToken);

                if (deleted)
                    deletedCount++;
            }
            catch (RequestFailedException exception) when (exception.Status == 412)
            {
            }
        }

        return deletedCount;
    }

    private string BlobPathFor(string key)
    {
        ValidateKey(key);
        return $"{_prefix}/{key}.json";
    }

    private string KeyFromBlobPath(string blobName)
    {
        var withoutPrefix = blobName[(_prefix.Length + 1)..];
        return withoutPrefix[..^".json".Length];
    }

    private static void ValidateKey(string key)
    {
        if (string.IsNullOrWhiteSpace(key))
        {
            throw new ArgumentException("Key must not be null, empty, or whitespace.", nameof(key));
        }

        if (key.Contains('/') || key.Contains('\\') || key.Contains(".."))
        {
            throw new ArgumentException("Key must not contain path separators or '..'.", nameof(key));
        }
    }

    private static string ValidatePrefix(string prefix)
    {
        if (prefix.Contains('\\') || prefix.Contains(".."))
        {
            throw new ArgumentException("Prefix must not contain '\\' or '..'.", nameof(prefix));
        }

        return prefix;
    }
}
