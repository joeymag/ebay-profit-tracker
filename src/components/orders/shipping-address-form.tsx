"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, MapPin } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { StoredOrder } from "@/lib/orders/types";

function splitName(name: string | null): { firstName: string; lastName: string } {
  const parts = name?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: "" };
  return { firstName: parts[0]!, lastName: parts.slice(1).join(" ") };
}

export function ShippingAddressForm({ order }: { order: StoredOrder }) {
  const router = useRouter();
  const hasAddress = Boolean(
    order.shippingAddress?.address1 ||
      order.shippingAddress?.city ||
      order.shippingAddress?.zip,
  );
  const [open, setOpen] = useState(!hasAddress);
  const name = splitName(order.buyerName);
  const [firstName, setFirstName] = useState(name.firstName);
  const [lastName, setLastName] = useState(name.lastName);
  const [address1, setAddress1] = useState(order.shippingAddress?.address1 ?? "");
  const [address2, setAddress2] = useState(order.shippingAddress?.address2 ?? "");
  const [city, setCity] = useState(order.shippingAddress?.city ?? "");
  const [province, setProvince] = useState(order.shippingAddress?.province ?? "");
  const [zip, setZip] = useState(order.shippingAddress?.zip ?? "");
  const [countryCode, setCountryCode] = useState(
    order.shippingAddress?.countryCode ?? "GB",
  );
  const [phone, setPhone] = useState(order.shippingAddress?.phone ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const response = await fetch(
        `/api/shopify/orders/${order.shopifyId}/shipping-address`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            firstName,
            lastName,
            address1,
            address2,
            city,
            province,
            zip,
            countryCode,
            phone,
          }),
        },
      );
      const payload = (await response.json()) as {
        ok: boolean;
        error?: string;
        warning?: string;
      };
      if (!payload.ok) {
        setError(payload.error ?? "Could not save the address.");
        return;
      }
      setSaved(true);
      setError(payload.warning ?? null);
      router.refresh();
    } catch {
      setError("Could not save the address.");
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        <MapPin className="size-4" />
        Edit address
      </Button>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3">
      <p className="text-sm font-medium">
        {hasAddress ? "Edit shipping address" : "Add shipping address"}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="First name" value={firstName} onChange={setFirstName} />
        <Field label="Last name" value={lastName} onChange={setLastName} />
        <Field
          label="Address line 1"
          value={address1}
          onChange={setAddress1}
          className="sm:col-span-2"
        />
        <Field
          label="Address line 2"
          value={address2}
          onChange={setAddress2}
          className="sm:col-span-2"
        />
        <Field label="City" value={city} onChange={setCity} />
        <Field label="County" value={province} onChange={setProvince} />
        <Field label="Postcode" value={zip} onChange={setZip} />
        <Field label="Country" value={countryCode} onChange={setCountryCode} />
        <Field
          label="Phone"
          value={phone}
          onChange={setPhone}
          className="sm:col-span-2"
        />
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {saved && !error ? (
        <p className="text-sm text-emerald-700 dark:text-emerald-400">
          Saved to Shopify.
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="button" disabled={saving} onClick={() => void save()}>
          {saving ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              Saving…
            </>
          ) : (
            "Save to Shopify"
          )}
        </Button>
        {hasAddress ? (
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const id = `ship-${label.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <div className={className ? `space-y-1.5 ${className}` : "space-y-1.5"}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input id={id} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}
