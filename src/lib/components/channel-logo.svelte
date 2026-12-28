<script lang="ts">
  // Ikon aplikasi resmi dari App Store Indonesia.
  import shopee from "$lib/assets/kanal/shopee.png";
  import tiktok from "$lib/assets/kanal/tiktok.png";
  import lazada from "$lib/assets/kanal/lazada.png";
  import tokopedia from "$lib/assets/kanal/tokopedia.png";
  import StoreIcon from "@lucide/svelte/icons/store";
  import Globe2Icon from "@lucide/svelte/icons/globe-2";
  import WarehouseIcon from "@lucide/svelte/icons/warehouse";

  let { name, size = "sm" }: { name: string; size?: "sm" | "md" | "lg" } = $props();

  const LOGO = { shopee, tiktok, lazada, tokopedia };
  const key = $derived(name.trim().toLowerCase());
  const logo = $derived(Object.entries(LOGO).find(([kanal]) => key.includes(kanal))?.[1]);
  const Ikon = $derived(key.includes("web") ? Globe2Icon : key.includes("gudang") ? WarehouseIcon : StoreIcon);
</script>

<span class={`channel-logo channel-logo-${size}`} class:channel-logo-ikon={!logo} aria-hidden="true">
  {#if logo}<img src={logo} alt="" />{:else}<Ikon class="h-3/5 w-3/5" stroke-width={2} />{/if}
</span>

<style>
  .channel-logo {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    border-radius: 22%;
  }
  .channel-logo img { display: block; width: 100%; height: 100%; }
  .channel-logo-ikon { color: #1d2b53; background: #e8e1d0; }
  .channel-logo-sm { width: 1.15rem; height: 1.15rem; }
  .channel-logo-md { width: 1.65rem; height: 1.65rem; }
  .channel-logo-lg { width: 2.25rem; height: 2.25rem; }
</style>
