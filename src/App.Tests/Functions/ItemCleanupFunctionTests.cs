using App.Cleanup.Functions;
using App.Core.Models;
using App.Core.Storage;
using AwesomeAssertions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;

namespace App.Tests.Functions;

public sealed class ItemCleanupFunctionTests
{
    private readonly DateTimeOffset _now = DateTimeOffset.Parse("2026-11-29T12:00:00Z");

    [Fact]
    public async Task Run_OldAndNewItemsStored_DeletesOnlyItemsOlderThanDefaultRetention()
    {
        var items = new List<Item>
        {
            new() { Id = "old", Name = "Old", CreatedAt = _now.AddDays(-15) },
            new() { Id = "new", Name = "New", CreatedAt = _now.AddDays(-13) }
        };
        var store = CreateStore(items);
        var function = CreateFunction(store, new Dictionary<string, string?>());

        await function.Run(default!, CancellationToken.None);

        items.Select(item => item.Id).Should().Equal("new");
        await store.Received(1).DeleteOlderThanAsync(
            _now.AddDays(-14),
            Arg.Any<Func<Item, DateTimeOffset>>(),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Run_CleanupDisabled_LeavesItemsAndDoesNotCallStore()
    {
        var items = new List<Item>
        {
            new() { Id = "old", Name = "Old", CreatedAt = _now.AddDays(-30) }
        };
        var store = CreateStore(items);
        var function = CreateFunction(store, new Dictionary<string, string?>
        {
            ["ITEM_CLEANUP_ENABLED"] = "false"
        });

        await function.Run(default!, CancellationToken.None);

        items.Select(item => item.Id).Should().Equal("old");
        await store.DidNotReceive().DeleteOlderThanAsync(
            Arg.Any<DateTimeOffset>(),
            Arg.Any<Func<Item, DateTimeOffset>>(),
            Arg.Any<CancellationToken>());
    }

    private ItemCleanupFunction CreateFunction(IBlobJsonStore<Item> store, Dictionary<string, string?> settings)
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();
        return new ItemCleanupFunction(store, configuration, new FixedTimeProvider(_now), NullLogger<ItemCleanupFunction>.Instance);
    }

    private static IBlobJsonStore<Item> CreateStore(List<Item> items)
    {
        var store = Substitute.For<IBlobJsonStore<Item>>();
        store.DeleteOlderThanAsync(
                Arg.Any<DateTimeOffset>(),
                Arg.Any<Func<Item, DateTimeOffset>>(),
                Arg.Any<CancellationToken>())
            .Returns(call =>
            {
                var cutoff = call.Arg<DateTimeOffset>();
                var createdAt = call.Arg<Func<Item, DateTimeOffset>>();
                var removed = items.Where(item => createdAt(item) < cutoff).ToList();
                foreach (var item in removed)
                    items.Remove(item);
                return Task.FromResult(removed.Count);
            });
        return store;
    }

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
