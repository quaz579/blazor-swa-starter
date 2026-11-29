using App.Core.Models;
using App.Core.Storage;
using App.Storage;
using Microsoft.Azure.Functions.Worker;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

var host = new HostBuilder()
    .ConfigureFunctionsWorkerDefaults()
    .ConfigureServices((context, services) =>
    {
        var connectionString = context.Configuration["AZURE_STORAGE_CONNECTION_STRING"]
            ?? context.Configuration["AzureWebJobsStorage"]
            ?? "UseDevelopmentStorage=true";
        services.AddSingleton(new BlobJsonStoreOptions<Item> { Prefix = "items" });
        services.AddSingleton<BlobJsonStore<Item>>(sp => new BlobJsonStore<Item>(
            connectionString,
            sp.GetRequiredService<BlobJsonStoreOptions<Item>>(),
            sp.GetRequiredService<ILogger<BlobJsonStore<Item>>>()));
        services.AddSingleton<IBlobJsonStore<Item>>(sp => sp.GetRequiredService<BlobJsonStore<Item>>());
        services.AddSingleton(TimeProvider.System);
    })
    .Build();

host.Run();
