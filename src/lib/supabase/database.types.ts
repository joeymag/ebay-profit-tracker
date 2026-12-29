export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      orders: {
        Row: {
          shopify_id: number;
          order_number: string;
          created_at: string;
          cancelled_at: string | null;
          financial_status: string;
          fulfillment_status: string | null;
          tags: string | null;
          buyer_name: string | null;
          ebay_username: string | null;
          ebay_order_id: string | null;
          amazon_order_id: string | null;
          temu_order_id: string | null;
          amazon_deliver_by_at: string | null;
          ebay_deliver_by_at: string | null;
          shipping_address1: string | null;
          shipping_address2: string | null;
          shipping_city: string | null;
          shipping_province: string | null;
          shipping_zip: string | null;
          shipping_country: string | null;
          shipping_country_code: string | null;
          shipping_phone: string | null;
          latitude: number | null;
          longitude: number | null;
          geocode_region: string | null;
          geocoded_at: string | null;
          currency: string;
          revenue: number;
          refund_amount: number;
          refunded_at: string | null;
          subtotal: number;
          tax: number;
          shipping_charged: number;
          shipping_label_cost: number | null;
          shipping_label_gid: string | null;
          ebay_fee_rate: number | null;
          ebay_ads_fee_rate: number | null;
          ebay_fees_actual: number | null;
          ebay_ads_fee_actual: number | null;
          ebay_fees_synced_at: string | null;
          amazon_fees_actual: number | null;
          amazon_ads_fee_actual: number | null;
          amazon_fees_synced_at: string | null;
          temu_fees_actual: number | null;
          temu_adjustment_actual: number | null;
          temu_fees_synced_at: string | null;
          temu_payout_actual: number | null;
          temu_customer_paid: number | null;
          temu_retail_gross: number | null;
          temu_refund_actual: number | null;
          temu_refund_original: number | null;
          temu_revenue_original: number | null;
          temu_settled_at: string | null;
          temu_amount_retry_at: string | null;
          product_cost: number | null;
          product_cost_manual: boolean;
          shipping_service: string | null;
          shipping_carrier: string | null;
          tracking_numbers: string[];
          tracking_url: string | null;
          shipment_status: string | null;
          delivered_at: string | null;
          item_count: number;
          cost: number | null;
          profit: number | null;
          shopify_updated_at: string | null;
          synced_at: string;
        };
        Insert: {
          shopify_id: number;
          order_number: string;
          created_at: string;
          cancelled_at: string | null;
          financial_status: string;
          fulfillment_status?: string | null;
          tags?: string | null;
          buyer_name?: string | null;
          ebay_username?: string | null;
          ebay_order_id?: string | null;
          amazon_order_id?: string | null;
          temu_order_id?: string | null;
          amazon_deliver_by_at?: string | null;
          ebay_deliver_by_at?: string | null;
          shipping_address1?: string | null;
          shipping_address2?: string | null;
          shipping_city?: string | null;
          shipping_province?: string | null;
          shipping_zip?: string | null;
          shipping_country?: string | null;
          shipping_country_code?: string | null;
          shipping_phone?: string | null;
          latitude?: number | null;
          longitude?: number | null;
          geocode_region?: string | null;
          geocoded_at?: string | null;
          currency?: string;
          revenue: number;
          refund_amount?: number;
          refunded_at?: string | null;
          subtotal: number;
          tax?: number;
          shipping_charged?: number;
          shipping_label_cost?: number | null;
          shipping_label_gid?: string | null;
          ebay_fee_rate?: number | null;
          ebay_ads_fee_rate?: number | null;
          ebay_fees_actual?: number | null;
          ebay_ads_fee_actual?: number | null;
          ebay_fees_synced_at?: string | null;
          amazon_fees_actual?: number | null;
          amazon_ads_fee_actual?: number | null;
          amazon_fees_synced_at?: string | null;
          temu_fees_actual?: number | null;
          temu_adjustment_actual?: number | null;
          temu_fees_synced_at?: string | null;
          temu_payout_actual?: number | null;
          temu_customer_paid?: number | null;
          temu_retail_gross?: number | null;
          temu_refund_actual?: number | null;
          temu_refund_original?: number | null;
          temu_revenue_original?: number | null;
          temu_settled_at?: string | null;
          temu_amount_retry_at?: string | null;
          product_cost?: number | null;
          product_cost_manual?: boolean;
          shipping_service?: string | null;
          shipping_carrier?: string | null;
          tracking_numbers?: string[];
          tracking_url?: string | null;
          shipment_status?: string | null;
          delivered_at?: string | null;
          item_count?: number;
          cost?: number | null;
          profit?: number | null;
          shopify_updated_at?: string | null;
          synced_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["orders"]["Insert"]>;
        Relationships: [];
      };
      order_line_items: {
        Row: {
          shopify_line_item_id: number;
          shopify_order_id: number;
          title: string;
          quantity: number;
          sku: string | null;
          temu_sku: string | null;
          price: number;
          image_url: string | null;
        };
        Insert: {
          shopify_line_item_id: number;
          shopify_order_id: number;
          title: string;
          quantity: number;
          sku?: string | null;
          temu_sku?: string | null;
          price: number;
          image_url?: string | null;
        };
        Update: Partial<
          Database["public"]["Tables"]["order_line_items"]["Insert"]
        >;
        Relationships: [];
      };
      deleted_orders: {
        Row: {
          shopify_id: number;
          deleted_at: string;
        };
        Insert: {
          shopify_id: number;
          deleted_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["deleted_orders"]["Insert"]
        >;
        Relationships: [];
      };
      sync_runs: {
        Row: {
          id: string;
          started_at: string;
          completed_at: string | null;
          orders_imported: number;
          postage_labels_found: number;
          tracking_found: number;
          status: string;
        };
        Insert: {
          id?: string;
          started_at?: string;
          completed_at?: string | null;
          orders_imported?: number;
          postage_labels_found?: number;
          tracking_found?: number;
          status?: string;
        };
        Update: Partial<Database["public"]["Tables"]["sync_runs"]["Insert"]>;
        Relationships: [];
      };
      products: {
        Row: {
          sku: string;
          title: string;
          unit_cost: number | null;
          default_postage: number | null;
          image_url: string | null;
          shopify_product_id: number | null;
          temu_sku: string | null;
          temu_price: number | null;
          temu_price_currency: string | null;
          supplier_code?: string | null;
          updated_at: string;
        };
        Insert: {
          sku: string;
          title: string;
          unit_cost?: number | null;
          default_postage?: number | null;
          image_url?: string | null;
          shopify_product_id?: number | null;
          temu_sku?: string | null;
          temu_price?: number | null;
          temu_price_currency?: string | null;
          supplier_code?: string | null;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["products"]["Insert"]>;
        Relationships: [];
      };
      amazon_oauth: {
        Row: {
          id: string;
          refresh_token: string;
          seller_id: string | null;
          updated_at: string;
        };
        Insert: {
          id: string;
          refresh_token: string;
          seller_id?: string | null;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["amazon_oauth"]["Insert"]>;
        Relationships: [];
      };
      temu_oauth: {
        Row: {
          id: string;
          app_key: string;
          app_secret: string;
          access_token: string;
          region: string;
          mall_id: string | null;
          updated_at: string;
        };
        Insert: {
          id: string;
          app_key: string;
          app_secret: string;
          access_token: string;
          region?: string;
          mall_id?: string | null;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["temu_oauth"]["Insert"]>;
        Relationships: [];
      };
      temu_settlement_transactions: {
        Row: {
          id: number;
          txn_date: string;
          transaction_type: string;
          external_id: string;
          product_details: string | null;
          product_charges: number;
          other_amount: number;
          total: number;
          currency: string;
          temu_order_id: string | null;
          shopify_id: number | null;
          linked_by: string | null;
          source_file: string | null;
          imported_at: string;
          retail_price: number | null;
          platform_discount: number | null;
          seller_discount: number | null;
          service_fee: number | null;
          platform_incentive: number | null;
          shipping: number | null;
          platform_incentive_shipping: number | null;
          product_tax: number | null;
          platform_incentive_tax: number | null;
          shipping_tax: number | null;
          buyer_gross: number | null;
          settlement_tax: number | null;
        };
        Insert: {
          id?: number;
          txn_date: string;
          transaction_type: string;
          external_id: string;
          product_details?: string | null;
          product_charges?: number;
          other_amount?: number;
          total: number;
          currency?: string;
          temu_order_id?: string | null;
          shopify_id?: number | null;
          linked_by?: string | null;
          source_file?: string | null;
          imported_at?: string;
          retail_price?: number | null;
          platform_discount?: number | null;
          seller_discount?: number | null;
          service_fee?: number | null;
          platform_incentive?: number | null;
          shipping?: number | null;
          platform_incentive_shipping?: number | null;
          product_tax?: number | null;
          platform_incentive_tax?: number | null;
          shipping_tax?: number | null;
          buyer_gross?: number | null;
          settlement_tax?: number | null;
        };
        Update: Partial<
          Database["public"]["Tables"]["temu_settlement_transactions"]["Insert"]
        >;
        Relationships: [];
      };
      amazon_listings_cache: {
        Row: {
          marketplace_id: string;
          listings: unknown;
          fetched_at: string;
        };
        Insert: {
          marketplace_id: string;
          listings?: unknown;
          fetched_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["amazon_listings_cache"]["Insert"]
        >;
        Relationships: [];
      };
      amazon_listings: {
        Row: {
          sku: string;
          marketplace_id: string;
          asin: string | null;
          listing_id: string | null;
          parent_sku: string | null;
          parentage: "parent" | "child" | "standalone";
          child_skus: string[];
          product_type: string | null;
          title: string | null;
          description: string | null;
          bullet_points: string[];
          generic_keywords: string | null;
          image_urls: string[];
          price: number | null;
          quantity: number | null;
          fulfillment_channel: string | null;
          condition: string | null;
          status: string | null;
          product_url: string | null;
          raw_attributes: Json;
          updated_at: string;
          synced_at: string;
        };
        Insert: {
          sku: string;
          marketplace_id: string;
          asin?: string | null;
          listing_id?: string | null;
          parent_sku?: string | null;
          parentage?: "parent" | "child" | "standalone";
          child_skus?: string[];
          product_type?: string | null;
          title?: string | null;
          description?: string | null;
          bullet_points?: string[];
          generic_keywords?: string | null;
          image_urls?: string[];
          price?: number | null;
          quantity?: number | null;
          fulfillment_channel?: string | null;
          condition?: string | null;
          status?: string | null;
          product_url?: string | null;
          raw_attributes?: Json;
          updated_at?: string;
          synced_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["amazon_listings"]["Insert"]
        >;
        Relationships: [];
      };
      amazon_competitive_cache: {
        Row: {
          sku: string;
          channel: string;
          snapshot: unknown;
          fetched_at: string;
        };
        Insert: {
          sku: string;
          channel?: string;
          snapshot: unknown;
          fetched_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["amazon_competitive_cache"]["Insert"]
        >;
        Relationships: [];
      };
      ebay_competitor_listings: {
        Row: {
          id: string;
          our_listing_id: string;
          competitor_name: string;
          competitor_item_id: string;
          competitor_title: string | null;
          competitor_url: string | null;
          variation_count: number;
          prices: unknown;
          fetched_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          our_listing_id: string;
          competitor_name: string;
          competitor_item_id: string;
          competitor_title?: string | null;
          competitor_url?: string | null;
          variation_count?: number;
          prices?: unknown;
          fetched_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["ebay_competitor_listings"]["Insert"]
        >;
        Relationships: [];
      };
      amazon_reprice_events: {
        Row: {
          id: number;
          sku: string;
          channel: string;
          from_price: number | null;
          to_price: number;
          source: string;
          reason: string | null;
          status: string;
          created_at: string;
        };
        Insert: {
          id?: number;
          sku: string;
          channel?: string;
          from_price?: number | null;
          to_price: number;
          source?: string;
          reason?: string | null;
          status?: string;
          created_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["amazon_reprice_events"]["Insert"]
        >;
        Relationships: [];
      };
      amazon_reprice_rules: {
        Row: {
          sku: string;
          channel: string;
          enabled: boolean;
          strategy: string;
          min_price: number | null;
          max_price: number | null;
          undercut_amount: number;
          gap_offset_amount: number;
          gap_offset_percent: number;
          quantity_discount_plan: unknown | null;
          updated_at: string;
        };
        Insert: {
          sku: string;
          channel?: string;
          enabled?: boolean;
          strategy?: string;
          min_price?: number | null;
          max_price?: number | null;
          undercut_amount?: number;
          gap_offset_amount?: number;
          gap_offset_percent?: number;
          quantity_discount_plan?: unknown | null;
          updated_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["amazon_reprice_rules"]["Insert"]
        >;
        Relationships: [];
      };
      amazon_reprice_sku_locks: {
        Row: {
          sku: string;
          holder: string;
          locked_at: string;
          expires_at: string;
        };
        Insert: {
          sku: string;
          holder: string;
          locked_at?: string;
          expires_at: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["amazon_reprice_sku_locks"]["Insert"]
        >;
        Relationships: [];
      };
      amazon_buybox_watch_latest: {
        Row: {
          id: string;
          payload: unknown;
          updated_at: string;
        };
        Insert: {
          id?: string;
          payload: unknown;
          updated_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["amazon_buybox_watch_latest"]["Insert"]
        >;
        Relationships: [];
      };
      quickbooks_oauth: {
        Row: {
          id: string;
          realm_id: string;
          refresh_token: string;
          access_token: string | null;
          access_expires_at: string | null;
          company_name: string | null;
          updated_at: string;
        };
        Insert: {
          id: string;
          realm_id: string;
          refresh_token: string;
          access_token?: string | null;
          access_expires_at?: string | null;
          company_name?: string | null;
          updated_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["quickbooks_oauth"]["Insert"]
        >;
        Relationships: [];
      };
      quickbooks_transactions: {
        Row: {
          id: string;
          realm_id: string;
          txn_key: string;
          txn_date: string;
          txn_type: string | null;
          doc_number: string | null;
          name: string | null;
          memo: string | null;
          account_name: string | null;
          split_account: string | null;
          amount: number;
          synced_at: string;
        };
        Insert: {
          id: string;
          realm_id: string;
          txn_key: string;
          txn_date: string;
          txn_type?: string | null;
          doc_number?: string | null;
          name?: string | null;
          memo?: string | null;
          account_name?: string | null;
          split_account?: string | null;
          amount: number;
          synced_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["quickbooks_transactions"]["Insert"]
        >;
        Relationships: [];
      };
      quickbooks_posted_orders: {
        Row: {
          channel: string;
          marketplace_order_id: string;
          entry_kind: string;
          shopify_id: number | null;
          order_number: string | null;
          qb_txn_id: string | null;
          qb_doc_number: string | null;
          gross_sale: number;
          tax: number;
          shipping_charged: number;
          fees: number | null;
          ads_fee: number | null;
          postage: number | null;
          clearing_amount: number;
          currency: string;
          posted_at: string;
        };
        Insert: {
          channel: string;
          marketplace_order_id: string;
          entry_kind: string;
          shopify_id?: number | null;
          order_number?: string | null;
          qb_txn_id?: string | null;
          qb_doc_number?: string | null;
          gross_sale: number;
          tax?: number;
          shipping_charged?: number;
          fees?: number | null;
          ads_fee?: number | null;
          postage?: number | null;
          clearing_amount: number;
          currency?: string;
          posted_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["quickbooks_posted_orders"]["Insert"]
        >;
        Relationships: [];
      };
      quickbooks_posted_payouts: {
        Row: {
          channel: string;
          payout_id: string;
          qb_txn_id: string | null;
          qb_doc_number: string | null;
          amount: number;
          currency: string;
          bank_account: string | null;
          posted_at: string;
        };
        Insert: {
          channel: string;
          payout_id: string;
          qb_txn_id?: string | null;
          qb_doc_number?: string | null;
          amount: number;
          currency?: string;
          bank_account?: string | null;
          posted_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["quickbooks_posted_payouts"]["Insert"]
        >;
        Relationships: [];
      };
      quickbooks_payout_holds: {
        Row: {
          channel: string;
          payout_id: string;
          amount: number | null;
          currency: string | null;
          paid_at: string | null;
          reason: string;
          held_at: string;
        };
        Insert: {
          channel: string;
          payout_id: string;
          amount?: number | null;
          currency?: string | null;
          paid_at?: string | null;
          reason: string;
          held_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["quickbooks_payout_holds"]["Insert"]
        >;
        Relationships: [];
      };
      marketplace_payments: {
        Row: {
          channel: string;
          external_id: string;
          paid_at: string | null;
          txn_type: string | null;
          status: string | null;
          reference: string | null;
          description: string | null;
          batch_id: string | null;
          product_charges: number | null;
          other_amount: number | null;
          amount: number | null;
          currency: string;
          synced_at: string;
        };
        Insert: {
          channel: string;
          external_id: string;
          paid_at?: string | null;
          txn_type?: string | null;
          status?: string | null;
          reference?: string | null;
          description?: string | null;
          batch_id?: string | null;
          product_charges?: number | null;
          other_amount?: number | null;
          amount?: number | null;
          currency?: string;
          synced_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["marketplace_payments"]["Insert"]
        >;
        Relationships: [];
      };
      ebay_oauth: {
        Row: {
          id: string;
          refresh_token: string;
          signing_jwe: string | null;
          signing_key_id: string | null;
          signing_private_key: string | null;
          updated_at: string;
        };
        Insert: {
          id: string;
          refresh_token: string;
          signing_jwe?: string | null;
          signing_key_id?: string | null;
          signing_private_key?: string | null;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["ebay_oauth"]["Insert"]>;
        Relationships: [];
      };
      ebay_listing_title_periods: {
        Row: {
          id: string;
          listing_id: string;
          title: string;
          sku: string | null;
          image_url: string | null;
          notes: string | null;
          applied_to_ebay: boolean;
          ebay_update_error: string | null;
          started_at: string;
          ended_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          listing_id: string;
          title: string;
          sku?: string | null;
          image_url?: string | null;
          notes?: string | null;
          applied_to_ebay?: boolean;
          ebay_update_error?: string | null;
          started_at?: string;
          ended_at?: string | null;
          created_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["ebay_listing_title_periods"]["Insert"]
        >;
        Relationships: [];
      };
      ebay_listing_traffic_days: {
        Row: {
          listing_id: string;
          metric_date: string;
          marketplace_id: string;
          title: string | null;
          search_impressions: number | null;
          total_impressions: number | null;
          all_impressions: number | null;
          views: number | null;
          click_through_rate: number | null;
          transactions: number | null;
          sales_conversion_rate: number | null;
          fetched_at: string;
        };
        Insert: {
          listing_id: string;
          metric_date: string;
          marketplace_id: string;
          title?: string | null;
          search_impressions?: number | null;
          total_impressions?: number | null;
          all_impressions?: number | null;
          views?: number | null;
          click_through_rate?: number | null;
          transactions?: number | null;
          sales_conversion_rate?: number | null;
          fetched_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["ebay_listing_traffic_days"]["Insert"]
        >;
        Relationships: [];
      };
      ebay_listing_traffic_sync: {
        Row: {
          metric_date: string;
          listing_count: number;
          fetched_at: string;
        };
        Insert: {
          metric_date: string;
          listing_count: number;
          fetched_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["ebay_listing_traffic_sync"]["Insert"]
        >;
        Relationships: [];
      };
      ebay_live_listings: {
        Row: {
          listing_id: string;
          sku: string;
          title: string | null;
          offer_id: string | null;
          status: string;
          format: string | null;
          marketplace_id: string;
          price: number | null;
          currency: string | null;
          quantity: number | null;
          image_url: string | null;
          item_web_url: string | null;
          promo_rate_percent: number | null;
          promo_ad_status: string | null;
          promo_campaign_name: string | null;
          promo_campaign_id: string | null;
          promo_ad_id: string | null;
          unit_cost: number | null;
          default_postage: number | null;
          transactions_last_30_days: number | null;
          synced_at: string;
        };
        Insert: {
          listing_id: string;
          sku: string;
          title?: string | null;
          offer_id?: string | null;
          status: string;
          format?: string | null;
          marketplace_id: string;
          price?: number | null;
          currency?: string | null;
          quantity?: number | null;
          image_url?: string | null;
          item_web_url?: string | null;
          promo_rate_percent?: number | null;
          promo_ad_status?: string | null;
          promo_campaign_name?: string | null;
          promo_campaign_id?: string | null;
          promo_ad_id?: string | null;
          unit_cost?: number | null;
          default_postage?: number | null;
          transactions_last_30_days?: number | null;
          synced_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["ebay_live_listings"]["Insert"]
        >;
        Relationships: [];
      };
      ebay_description_template: {
        Row: {
          id: string;
          html: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          html: string;
          updated_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["ebay_description_template"]["Insert"]
        >;
        Relationships: [];
      };
      inventory_masters: {
        Row: {
          sku: string;
          pack_size: number;
          pieces_on_hand: number;
          label: string | null;
          updated_at: string;
        };
        Insert: {
          sku: string;
          pack_size: number;
          pieces_on_hand?: number;
          label?: string | null;
          updated_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["inventory_masters"]["Insert"]
        >;
        Relationships: [];
      };
      inventory_child_mappings: {
        Row: {
          child_sku: string;
          master_sku: string;
          pieces_per_unit: number;
          label: string | null;
          updated_at: string;
        };
        Insert: {
          child_sku: string;
          master_sku: string;
          pieces_per_unit: number;
          label?: string | null;
          updated_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["inventory_child_mappings"]["Insert"]
        >;
        Relationships: [];
      };
      inventory_consumption: {
        Row: {
          shopify_line_item_id: number;
          shopify_order_id: number;
          master_sku: string;
          pieces_consumed: number;
          updated_at: string;
        };
        Insert: {
          shopify_line_item_id: number;
          shopify_order_id: number;
          master_sku: string;
          pieces_consumed: number;
          updated_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["inventory_consumption"]["Insert"]
        >;
        Relationships: [];
      };
      pipeline_runs: {
        Row: {
          id: string;
          started_at: string;
          completed_at: string | null;
          trigger: string;
          dry_run: boolean;
          status: string;
          posting_switches: Json;
          imported: Json;
          held: Json;
          would_post: Json;
          settlement_api: Json;
          error: string | null;
        };
        Insert: {
          id?: string;
          started_at?: string;
          completed_at?: string | null;
          trigger: string;
          dry_run?: boolean;
          status?: string;
          posting_switches?: Json;
          imported?: Json;
          held?: Json;
          would_post?: Json;
          settlement_api?: Json;
          error?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["pipeline_runs"]["Insert"]>;
        Relationships: [];
      };
      pipeline_failures: {
        Row: {
          id: number;
          created_at: string;
          channel: string;
          order_number: string | null;
          marketplace_order_id: string | null;
          doc_number: string | null;
          error: string;
          attempts: number;
          notified: boolean;
          uk_time: string;
        };
        Insert: {
          id?: number;
          created_at?: string;
          channel: string;
          order_number?: string | null;
          marketplace_order_id?: string | null;
          doc_number?: string | null;
          error: string;
          attempts?: number;
          notified?: boolean;
          uk_time: string;
        };
        Update: Partial<Database["public"]["Tables"]["pipeline_failures"]["Insert"]>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
