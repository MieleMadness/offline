# Publishing Offline for free on Windows

Microsoft signs [Store MSIX packages](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options) after certification. You do not need to buy a signing certificate for this route. The standalone installer and portable ZIP remain unsigned test builds.

## Reserve the app name

1. Open [Microsoft Store developer enrollment](https://storedeveloper.microsoft.com/) and sign in yourself. Complete any identity checks directly with Microsoft. The [account guide](https://learn.microsoft.com/en-us/windows/apps/publish/partner-center/open-a-developer-account?pivots=store-installer-msix) lists free registration in the new onboarding flow. Read the account types carefully. An individual account cannot be converted to a company account later. If you encounter a fee, stop before paying and check the enrollment route.
2. In Partner Center, go to **Apps & games**. If Offline already appears there, open it. Otherwise choose **New product → MSIX or PWA app**.
3. Enter **Offline** and choose **Check availability**. If available, select **Reserve product name**. If it is taken, try **Offline by MieleMadness** if that name suits you. Use the exact reserved name in the listing and package. [Microsoft's name reservation guide](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/reserve-your-apps-name) shows the steps.
4. Open **Product management → Product identity**. Copy these [public identity values](https://learn.microsoft.com/en-us/windows/apps/publish/view-app-identity-details) exactly. Never send passwords, verification codes, identity documents or account keys to a developer.

| Microsoft field | Packaging argument |
| --- | --- |
| Package/Identity/Name | `-IdentityName` |
| Package/Identity/Publisher including `CN=` | `-Publisher` |
| Package/Properties/PublisherDisplayName | `-PublisherDisplayName` |
| Reserved product name | `-DisplayName` |

## Prepare the review package

Complete the clean build and source preparation in [the release checklist](RELEASE.md). The default command `./scripts/package-msix.ps1` tests a placeholder identity. Do not submit this file. Use the assigned values for an actual candidate.

```powershell
./scripts/package-msix.ps1 -Store -IdentityName $packageName -Publisher $publisher -PublisherDisplayName $publisherName -DisplayName $reservedName
```

This generates an unsigned local MSIX. It does not upload or publish anything. Verify the manifest against Partner Center and confirm the version is greater than all previous submissions for this identity. Keep 0.x rehearsals off the intended 1.0 listing. Complete Windows App Certification Kit and clean-device tests before submission.

## Before submitting

- Choose free pricing. Use the final [Offline license](../LICENSE) in [Additional license terms](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/add-additional-information). A blank field uses Microsoft's standard license. Confirm compatibility with the Store agreement and check the corresponding source is included.
- Supply the approved [privacy notice](PRIVACY.md) at a publicly accessible URL, a support URL, actual screenshots with synthetic data and an accurate supported-versions list.
- Explain the full-trust capability to reviewers. Offline runs a desktop executable, uses a native picker to open user-selected ZIPs and parses local files in Rust. It displays records in WebView2 without requiring a social account or administrator privileges.
- Include synthetic test instructions and check installation, offline startup, updating and removal using a certified package. Record identity, publisher, version and test evidence. Do not enable public availability until approved.
