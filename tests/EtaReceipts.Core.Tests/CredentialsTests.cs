using EtaReceipts.Uploader;
using Xunit;

namespace EtaReceipts.Core.Tests;

public class CredentialsTests
{
    [Fact]
    public void KeyValueFormat()
    {
        var c = PortalCredentials.Parse("# تعليق\r\nusername= user@example.com \r\npassword=p a=ss \r\n");
        Assert.NotNull(c);
        Assert.Equal("user@example.com", c!.Username);
        Assert.DoesNotContain("p a", c.ToString());
    }

    [Fact]
    public void TwoLineFormat() => Assert.Equal("someone", PortalCredentials.Parse("someone\nsecret\n")!.Username);

    [Fact]
    public void EmptyTemplateMeansManualSignIn()
    {
        Assert.Null(PortalCredentials.Parse("# x\nusername=\npassword=\n"));
        Assert.Null(PortalCredentials.Parse(""));
        Assert.Null(PortalCredentials.Parse("username=a\n"));
    }

    [Fact]
    public void ShippedTemplateHasNoValues()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "src", "EtaReceipts.Desktop", "credentials.example.txt");
        Assert.Null(PortalCredentials.Parse(File.ReadAllText(path)));
    }
}
