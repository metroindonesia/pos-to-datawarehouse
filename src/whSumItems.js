import pgPromise from "pg-promise";

const pgp = pgPromise();

export async function summaryItems(tx, id, data_method) {
  try {
    const taxPct = 1.11;
    const cleanStr = (val) => String(val || "").trim();

    const payAgg = await tx.oneOrNone(
      `SELECT 
         COALESCE(SUM(
           CASE 
             WHEN (B.code = '20492' OR B.code = '20498') AND B.card_no = '7777' THEN B.amount
             WHEN B.code = '20496' AND B.card_no IN (
               SELECT bin_card FROM dm_bank WHERE edc_code = '20496'
             ) THEN B.amount
             ELSE 0 
           END
         ), 0) AS disc_payment,

         COALESCE(SUM(
           CASE 
             WHEN (B.code = '16400') THEN B.amount
             ELSE 0 
           END
         ), 0) AS disc_gvchr,

         COALESCE(SUM(B.amount), 0) AS tot_payment,

         COALESCE(SUM(
           CASE 
             WHEN B.code = '20496' AND B.card_no NOT IN (
               SELECT bin_card FROM dm_bank WHERE edc_code = '20496'
             ) THEN B.amount
             ELSE 0 
           END
         ), 0) AS disc_coupon,

         MAX(
           CASE 
             WHEN B.code = '20496' THEN B.card_no
             WHEN (B.code = '20492' OR B.code = '20498') AND B.card_no = '7777' THEN B.code
             ELSE NULL 
           END
         ) AS card_no_0

       FROM bonpayment B
       WHERE B.bon_id = $1 `,
      [id],
    );

    const discPayment0 = payAgg ? Number(payAgg.disc_payment) || 0 : 0;
    const totPayment0 = payAgg ? Number(payAgg.tot_payment) || 0 : 0;
    const discCoupon0 = payAgg ? Number(payAgg.disc_coupon) || 0 : 0;
    const discGvchr0 = payAgg ? Number(payAgg.disc_gvchr) || 0 : 0;
    const cardNo0 = payAgg ? payAgg.card_no_0 : null;

    const payNetwtCpn = totPayment0 - discCoupon0 - discGvchr0;
    const perDisPay = payNetwtCpn !== 0 ? Number(((discPayment0 / payNetwtCpn) * 100).toFixed(2)) : 0;

    const items = await tx.any(
      `SELECT B.line_id, B.bon_id, A.bon_date, A.bon_time, E.r_day, E.r_week, E.r_month, E.r_year,
              A.store_no, C.branch_name AS store_name, A.transaction_no, A.pos_code, A.site_code AS site_id,
              A.site_name, A.channel_id, A.channel_name, A.cashier_id, A.loyalty_id, A.loyalty_member, A.loyalty_name,
              A.transaction_type, A.transaction_status, A.transaction_flag, B.dept_no, B.class_no AS brand_id,
              B.sku, B.sku_promo, B.sku_promo_adhoc, B.qty, B.original_price, B.sales_price, B.sales_gross,
              B.sales_nett, B.staff_id, B.staff_name, B.discount_type, B.discount_percentage, B.flag, D.remark_item,
              B.kar_id, G.nama AS nama_kar, COALESCE(B.staff_disc, 0) AS staff_disc, COALESCE(B.discount_value, 0) AS discount_value,
              COALESCE(F.unit_cost * B.qty, 0) AS tot_cost
       FROM bonitem B
       INNER JOIN bon A ON B.bon_id = A.bon_id
       LEFT JOIN branch C ON A.store_no = C.branch_no
       LEFT JOIN flag_master D ON B.flag = D.flag_id
       LEFT JOIN dm_rtlwk E ON A.bon_date = E.r_date
       LEFT JOIN sku F ON B.sku = F.sku_no
       LEFT JOIN dm_karyawan G ON B.kar_id = G.nik
       WHERE B.bon_id = $1
         AND A.transaction_type NOT IN ('DEPOSIT')
         AND A.transaction_status = 'FINISH'
         AND B.flag NOT IN ('1', '2')
         AND A.pos_code NOT IN ('asd', 'qwe', 'zxc', 'T01', 'T02', 'fhy')
       ORDER BY B.line_id ASC`,
      [id],
    );

    if (!items || items.length === 0) {
      return;
    }

    const brandIds = Array.from(new Set(items.map((i) => i.brand_id).filter(Boolean)));
    const storeNos = Array.from(new Set(items.map((i) => i.store_no).filter(Boolean)));
    const bonDates = Array.from(
      new Set(
        items
          .map((i) => {
            if (!i.bon_date) return null;
            return i.bon_date instanceof Date ? i.bon_date.toISOString().split("T")[0] : String(i.bon_date).trim();
          })
          .filter(Boolean),
      ),
    );

    // 3. Pre-fetch Data Master / Lookup
    let brandsList = [];
    if (brandIds.length > 0) {
      brandsList = await tx.any(
        `SELECT b.brand_id, b.brand_name, b.product_type AS brand_type, b.vendor_id, b.vendor_name, 
                b.status_pkp, dp.partner_id, dp.partner_name, b.divisi_id, b.divisi_name
         FROM brand b 
         LEFT JOIN dm_partner dp ON b.vendor_id = dp.ref_value 
         WHERE b.brand_id = ANY($1)
         GROUP BY 1,2,3,4,5,6,7,8,9,10`,
        [brandIds],
      );
    }

    let marginRegList = [];
    let marginEventList = [];
    if (brandIds.length > 0 && storeNos.length > 0) {
      marginRegList = await tx.any(
        `SELECT store_no, brand_id, sku_no, margin 
         FROM margin_regular 
         WHERE store_no = ANY($1) AND brand_id = ANY($2)`,
        [storeNos, brandIds],
      );

      if (bonDates.length > 0) {
        marginEventList = await tx.any(
          `SELECT store_no, brand_id, sku_no, tgl, margin 
           FROM event_margin 
           WHERE store_no = ANY($1) AND brand_id = ANY($2) AND tgl = ANY($3::date[])`,
          [storeNos, brandIds, bonDates],
        );
      }
    }

    let eventOdsList = [];
    let bebanRegList = [];
    if (cardNo0 && brandIds.length > 0) {
      if (bonDates.length > 0) {
        eventOdsList = await tx.any(
          `SELECT bank, bank_descr, tgl, brand_id, tot_beban, beban_vendor, beban_metro, beban_bank
           FROM event_ods
           WHERE bank = $1 AND brand_id = ANY($2) AND tgl = ANY($3::date[])
           GROUP BY bank, bank_descr, tgl, brand_id, tot_beban, beban_vendor, beban_metro, beban_bank`,
          [cardNo0, brandIds, bonDates],
        );
      }

      bebanRegList = await tx.any(
        `SELECT store_no, brand_id, percent_d, kode_trans, card_no, bank, beban_vendor, beban_metro, beban_bank
         FROM beban_regular
         WHERE (kode_trans = $1 OR card_no = $1) AND brand_id = ANY($2)
         GROUP BY store_no, brand_id, percent_d, kode_trans, card_no, bank, beban_vendor, beban_metro, beban_bank`,
        [cardNo0, brandIds],
      );
    }

    let calCpn = 0;
    let calPerPay = 0;
    let calGvchr = 0;

    const insertData = items.map((item, idx) => {
      const isLastRow = idx === items.length - 1;
      const salesNett0 = Number(item.sales_nett) || 0;
      const salesGross0 = Number(item.sales_gross) || 0;
      const totCost0 = Number(item.tot_cost) || 0;
      const discPct0 = Number(item.discount_percentage) || 0;
      const storeNo0 = cleanStr(item.store_no);
      const brandId0 = cleanStr(item.brand_id);
      const bonDate0 = item.bon_date;
      const itemBonDateStr = bonDate0 instanceof Date ? bonDate0.toISOString().split("T")[0] : cleanStr(bonDate0);

      const brandMatch = brandsList.find((b) => cleanStr(b.brand_id) === brandId0);
      const brandName0 = brandMatch ? brandMatch.brand_name : null;
      const brandType0 = brandMatch ? brandMatch.brand_type : null;
      const vendorId0 = brandMatch ? brandMatch.vendor_id : null;
      const vendorName0 = brandMatch ? brandMatch.vendor_name : null;
      const statusPkp0 = brandMatch ? brandMatch.status_pkp : null;
      const partnerId0 = brandMatch ? brandMatch.partner_id : null;
      const partnerName0 = brandMatch ? brandMatch.partner_name : null;
      const divisiId0 = brandMatch ? brandMatch.divisi_id : null;
      const divisiName0 = brandMatch ? brandMatch.divisi_name : null;

      let skuPromoFinal = "";
      let margin0 = 0;
      let marginValue = 0;
      let totCostCalculated = 0;

      if (brandType0 !== "Direct Purchase") {
        skuPromoFinal = cleanStr(item.sku_promo_adhoc) !== "" ? cleanStr(item.sku_promo_adhoc) : cleanStr(item.sku_promo);

        if (skuPromoFinal === "000000" && discPct0 === 0) {
          const regMatch = marginRegList.find((m) => cleanStr(m.store_no) === storeNo0 && cleanStr(m.brand_id) === brandId0 && cleanStr(m.sku_no) === skuPromoFinal);
          margin0 = regMatch ? Number(regMatch.margin) || 0 : 0;
        } else {
          const eventMatch = marginEventList.find((m) => {
            const mDateStr = m.tgl instanceof Date ? m.tgl.toISOString().split("T")[0] : cleanStr(m.tgl);
            return cleanStr(m.store_no) === storeNo0 && cleanStr(m.brand_id) === brandId0 && cleanStr(m.sku_no) === skuPromoFinal && mDateStr === itemBonDateStr;
          });
          if (eventMatch) {
            margin0 = Number(eventMatch.margin) || 0;
          } else {
            const regMatch = marginRegList.find((m) => cleanStr(m.store_no) === storeNo0 && cleanStr(m.brand_id) === brandId0 && cleanStr(m.sku_no) === skuPromoFinal);
            margin0 = regMatch ? Number(regMatch.margin) || 0 : 0;
          }
        }

        marginValue = Math.round(salesNett0 * (margin0 / 100));
        totCostCalculated = salesNett0 - marginValue;
      } else {
        skuPromoFinal = cleanStr(item.sku_promo);
        margin0 = 100;
        marginValue = salesNett0;
        totCostCalculated = salesNett0 - totCost0;
      }

      let disCpnTrans = 0;
      let disPayTrans = 0;
      let disGvchrTrans = 0;

      if (isLastRow) {
        disGvchrTrans = Math.max(0, discGvchr0 - calGvchr);
        disCpnTrans = Math.max(0, discCoupon0 - calCpn);
        disPayTrans = Math.max(0, discPayment0 - calPerPay);
      } else {
        if (totPayment0 > 0) {
          disCpnTrans = Math.round((salesNett0 / totPayment0) * discCoupon0);
          disGvchrTrans = Math.round((salesNett0 / totPayment0) * discGvchr0);
        }
        if (payNetwtCpn > 0) {
          disPayTrans = Math.round((salesNett0 / payNetwtCpn) * discPayment0);
        }

        const sisaCpn = Math.max(0, discCoupon0 - calCpn);
        if (disCpnTrans > sisaCpn) {
          disCpnTrans = sisaCpn;
        }

        const sisaGvchr = Math.max(0, discGvchr0 - calGvchr);
        if (disGvchrTrans > sisaGvchr) {
          disGvchrTrans = sisaGvchr;
        }

        const sisaPay = Math.max(0, discPayment0 - calPerPay);
        if (disPayTrans > sisaPay) {
          disPayTrans = sisaPay;
        }
      }

      calCpn += disCpnTrans;
      calGvchr += disGvchrTrans;
      calPerPay += disPayTrans;

      let bank0 = null;
      let bebanVendor0 = 0;
      let bebanMetro0 = 0;
      let bebanBank0 = 0;
      let payDescr = null;

      if (cardNo0) {
        const odsMatch = eventOdsList.find((o) => {
          const oDateStr = o.tgl instanceof Date ? o.tgl.toISOString().split("T")[0] : cleanStr(o.tgl);
          const matchBank = cleanStr(o.bank) === cleanStr(cardNo0);
          const matchDate = oDateStr === itemBonDateStr;
          const matchBrand = cleanStr(o.brand_id) === brandId0;
          const matchBeban = Math.abs(Number(o.tot_beban || 0) - perDisPay) < 0.01;

          return matchBank && matchDate && matchBrand && matchBeban;
        });

        if (odsMatch) {
          bank0 = odsMatch.bank_descr || odsMatch.bank;
          bebanVendor0 = Number(odsMatch.beban_vendor) || 0;
          bebanMetro0 = Number(odsMatch.beban_metro) || 0;
          bebanBank0 = Number(odsMatch.beban_bank) || 0;
          payDescr = `ODS - ${bank0}`;
        } else {
          const regBebanMatch = bebanRegList.find((r) => {
            const matchStore = cleanStr(r.store_no) === storeNo0;
            const matchBrand = cleanStr(r.brand_id) === brandId0;
            const matchPercent = Math.abs(Number(r.percent_d || 0) - perDisPay) < 0.01;
            const matchCard = cleanStr(r.kode_trans) === cleanStr(cardNo0) || cleanStr(r.card_no) === cleanStr(cardNo0);

            return matchStore && matchBrand && matchPercent && matchCard;
          });

          if (regBebanMatch) {
            bank0 = regBebanMatch.bank;
            bebanVendor0 = Number(regBebanMatch.beban_vendor) || 0;
            bebanMetro0 = Number(regBebanMatch.beban_metro) || 0;
            bebanBank0 = Number(regBebanMatch.beban_bank) || 0;
            payDescr = `Reg - ${bank0}`;
          } else {
            payDescr = perDisPay !== 0 ? "Unknown Method" : null;
          }
        }
      }

      const netlesDisc = salesNett0 - disPayTrans - disCpnTrans - disGvchrTrans;
      const bbv0 = Math.round((bebanVendor0 / 100) * disPayTrans);
      const bbb0 = Math.round((bebanBank0 / 100) * disPayTrans);
      const bbm0 = disPayTrans - bbv0 - bbb0;

      const cogsValue = netlesDisc - totCostCalculated;
      const netLessVat = Math.round(netlesDisc / taxPct);
      const vat0 = netlesDisc - netLessVat;

      return {
        line_id: item.line_id,
        bon_id: item.bon_id,
        bon_date: item.bon_date,
        bon_time: item.bon_time,
        r_day: item.r_day,
        r_week: item.r_week,
        r_month: item.r_month,
        r_year: item.r_year,
        store_no: item.store_no,
        store_name: item.store_name,
        transaction_no: item.transaction_no,
        pos_code: item.pos_code,
        site_id: item.site_id,
        site_name: item.site_name,
        channel_id: item.channel_id,
        channel_name: item.channel_name,
        vendor_id: vendorId0,
        vendor_name: vendorName0,
        status_pkp: statusPkp0,
        unit_id: divisiId0,
        unit_name: divisiName0,
        patner_id: partnerId0,
        patner_name: partnerName0,
        cashier_id: item.cashier_id,
        loyalty_member: item.loyalty_member,
        loyalty_id: item.loyalty_id,
        loyalty_name: item.loyalty_name,
        transaction_type: item.transaction_type,
        transaction_status: item.transaction_status,
        transaction_flag: item.transaction_flag,
        dept_no: item.dept_no,
        brand_id: item.brand_id,
        brand_name: brandName0,
        brand_type: brandType0,
        sku: item.sku,
        sku_promo_ori: item.sku_promo,
        sku_promo_adhoc: item.sku_promo_adhoc,
        sku_promo: skuPromoFinal,
        qty: item.qty,
        original_price: item.original_price,
        sales_price: item.sales_price,
        sales_gross: salesGross0,
        sales_nett: salesNett0,
        staff_id: item.staff_id,
        staff_name: item.staff_name,
        staff_disc: Number(item.staff_disc) || 0,
        nik: item.kar_id,
        kar_name: item.nama_kar,
        discount_type: item.discount_type,
        discount_value: Number(item.discount_value) || 0,
        discount_percentage: discPct0,
        discount_coupon: disCpnTrans,
        discount_gvchr: disGvchrTrans,
        discount_payment: disPayTrans,
        disc_payment_percent: perDisPay,
        disc_payment_desc: payDescr,
        netsale: netlesDisc,
        margin_est: margin0,
        margin_final: margin0,
        marginvalue_est: marginValue,
        marginvalue_final: marginValue,
        cogs: cogsValue,
        vat: vat0,
        sales_nett_lessvat: netLessVat,
        beban_metro_est: bbm0,
        beban_vendor_est: bbv0,
        beban_bank_est: bbb0,
        beban_metro_final: bbm0,
        beban_vendor_final: bbv0,
        beban_bank_final: bbb0,
        flag: item.flag,
        remark: item.remark_item,
      };
    });

    if (insertData.length > 0) {
      const uniqueInsertData = Array.from(
        insertData
          .reduce((map, item) => {
            map.set(item.line_id, item);
            return map;
          }, new Map())
          .values(),
      );

      const cs = new pgp.helpers.ColumnSet(
        [
          "line_id",
          "bon_id",
          "bon_date",
          "bon_time",
          "r_day",
          "r_week",
          "r_month",
          "r_year",
          "store_no",
          "store_name",
          "transaction_no",
          "pos_code",
          "site_id",
          "site_name",
          "channel_id",
          "channel_name",
          "vendor_id",
          "vendor_name",
          "status_pkp",
          "unit_id",
          "unit_name",
          "patner_id",
          "patner_name",
          "cashier_id",
          "loyalty_member",
          "loyalty_id",
          "loyalty_name",
          "transaction_type",
          "transaction_status",
          "transaction_flag",
          "dept_no",
          "brand_id",
          "brand_name",
          "brand_type",
          "sku",
          "sku_promo_ori",
          "sku_promo_adhoc",
          "sku_promo",
          "qty",
          "original_price",
          "sales_price",
          "sales_gross",
          "sales_nett",
          "staff_id",
          "staff_name",
          "staff_disc",
          "nik",
          "kar_name",
          "discount_type",
          "discount_value",
          "discount_percentage",
          "discount_coupon",
          "discount_gvchr",
          "discount_payment",
          "disc_payment_percent",
          "disc_payment_desc",
          "netsale",
          "margin_est",
          "margin_final",
          "marginvalue_est",
          "marginvalue_final",
          "cogs",
          "vat",
          "sales_nett_lessvat",
          "beban_metro_est",
          "beban_vendor_est",
          "beban_bank_est",
          "beban_metro_final",
          "beban_vendor_final",
          "beban_bank_final",
          "flag",
          "remark",
        ],
        { table: "sumitem" },
      );

      let insertQuery = pgp.helpers.insert(uniqueInsertData, cs);

      insertQuery += ` ON CONFLICT (line_id) DO UPDATE SET
        sales_nett = EXCLUDED.sales_nett,
        discount_coupon = EXCLUDED.discount_coupon,
        discount_gvchr = EXCLUDED.discount_gvchr,
        discount_payment = EXCLUDED.discount_payment,
        disc_payment_percent = EXCLUDED.disc_payment_percent,
        disc_payment_desc = EXCLUDED.disc_payment_desc,
        netsale = EXCLUDED.netsale,
        vat = EXCLUDED.vat,
        sales_nett_lessvat = EXCLUDED.sales_nett_lessvat,
        margin_est = EXCLUDED.margin_est,
        margin_final = EXCLUDED.margin_final,
        marginvalue_est = EXCLUDED.marginvalue_est,
        marginvalue_final = EXCLUDED.marginvalue_final,
        cogs = EXCLUDED.cogs,
        beban_metro_est = EXCLUDED.beban_metro_est,
        beban_vendor_est = EXCLUDED.beban_vendor_est,
        beban_bank_est = EXCLUDED.beban_bank_est,
        beban_metro_final = EXCLUDED.beban_metro_final,
        beban_vendor_final = EXCLUDED.beban_vendor_final,
        beban_bank_final = EXCLUDED.beban_bank_final,
        flag = EXCLUDED.flag`;

      await tx.none(insertQuery);
    }
  } catch (err) {
    throw err;
  }
}
