export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { installLocalPreviewFetchGuard } = await import(
      "@/lib/local-preview/write-guard"
    );
    installLocalPreviewFetchGuard();
  }
}
