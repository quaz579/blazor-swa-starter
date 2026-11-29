using System.Globalization;
using App.Core.Models;
using App.Core.Storage;
using Microsoft.Azure.Functions.Worker;
using Microsoft.Azure.Functions.Worker.Extensions.Timer;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace App.Cleanup.Functions;

public sealed class ItemCleanupFunction(
    IBlobJsonStore<Item> store,
    IConfiguration configuration,
    TimeProvider timeProvider,
    ILogger<ItemCleanupFunction> logger)
{
    [Function("CleanupOldItems")]
    public async Task Run(
        [TimerTrigger("%ITEM_CLEANUP_SCHEDULE%")] TimerInfo timerInfo,
        CancellationToken cancellationToken)
    {
        if (!IsEnabled(configuration["ITEM_CLEANUP_ENABLED"]))
        {
            logger.LogInformation("Item cleanup is disabled");
            return;
        }

        var retentionDays = GetRetentionDays(configuration["ITEM_CLEANUP_RETENTION_DAYS"]);
        var cutoffUtc = timeProvider.GetUtcNow().AddDays(-retentionDays);
        var deletedCount = await store.DeleteOlderThanAsync(cutoffUtc, item => item.CreatedAt, cancellationToken);

        logger.LogInformation("Deleted {DeletedCount} items older than {CutoffUtc}", deletedCount, cutoffUtc);
    }

    private static bool IsEnabled(string? value)
    {
        if (value is null)
            return true;

        if (bool.TryParse(value, out var enabled))
            return enabled;

        throw new InvalidOperationException("ITEM_CLEANUP_ENABLED must be 'true' or 'false'.");
    }

    private static int GetRetentionDays(string? value)
    {
        if (value is null)
            return 14;

        if (int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var days) && days > 0)
            return days;

        throw new InvalidOperationException("ITEM_CLEANUP_RETENTION_DAYS must be a positive integer.");
    }
}
