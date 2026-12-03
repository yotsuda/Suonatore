param(
    [Parameter(Mandatory)][string[]]$Files,
    [string]$VaultUrl = $env:KEY_VAULT_URL,          # the Key Vault that holds the certificate (https://NAME.vault.azure.net/)
    [string]$Certificate = $env:SIGNING_CERT_NAME    # the certificate's name in it
)
# Authenticode-signs the files the package carries that Windows runs (the host, the plugin's DLL) with yotsuda's certificate
# (self-signed, https://github.com/yotsuda/code-signing): the key stays in Azure Key Vault, AzureSignTool signs through it
# with a token of the Azure CLI's sign-in — `az login` here, azure/login in the release workflow (.github/workflows/release.yml).
# Each file is timestamped (its signature stays good after the certificate ends) and its signer checked by the thumbprint
# (a self-signed root is not trusted on the machine, so the status says nothing).
$ErrorActionPreference = 'Stop'
$Thumbprint = '74E5208228DFB12A067747D536BF497B6E98C73C'
if (-not $VaultUrl -or -not $Certificate) { throw 'no Key Vault: give -VaultUrl and -Certificate, or set KEY_VAULT_URL and SIGNING_CERT_NAME' }
if (-not (Get-Command AzureSignTool -ErrorAction SilentlyContinue)) { throw 'no AzureSignTool: dotnet tool install --global AzureSignTool' }
# (the token from the Azure CLI, else from Azure PowerShell's Connect-AzAccount)
$token = if (Get-Command az -ErrorAction SilentlyContinue) {
    az account get-access-token --resource https://vault.azure.net --query accessToken -o tsv
} elseif (Get-Command Get-AzAccessToken -ErrorAction SilentlyContinue) {
    $t = (Get-AzAccessToken -ResourceUrl https://vault.azure.net -ErrorAction SilentlyContinue).Token
    if ($t -is [securestring]) { ConvertFrom-SecureString $t -AsPlainText } else { $t }
} else { throw 'no Azure sign-in: az login (the Azure CLI) or Connect-AzAccount (Az.Accounts)' }
if (-not $token) { throw 'no token for Key Vault: az login or Connect-AzAccount with the account that may sign' }
foreach ($file in $Files) {
    AzureSignTool sign --azure-key-vault-url $VaultUrl --azure-key-vault-certificate $Certificate --azure-key-vault-accesstoken $token `
        --file-digest sha256 --timestamp-rfc3161 'http://timestamp.digicert.com' `
        --description 'Suonatore - plays a Lily# score through VST3 instruments' --description-url 'https://github.com/yotsuda/Suonatore' `
        $file
    if ($LASTEXITCODE -ne 0) { throw "AzureSignTool did not sign $file" }
    $signer = (Get-AuthenticodeSignature $file).SignerCertificate.Thumbprint
    if ($signer -ne $Thumbprint) { throw "$file is signed by $signer, not $Thumbprint" }
    "signed $file"
}
