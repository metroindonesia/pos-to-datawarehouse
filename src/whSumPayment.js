import pgPromise from "pg-promise";

const pgp = pgPromise();

export async function summaryPayments(tx, id, data_method) {
  try {

    const payments = await tx.query(
      `SELECT B.line_id, B.bon_id, A.bon_date, A.bon_time, A.store_no, C.branch_name AS store_name,
              A.transaction_no, A.pos_code, A.site_code, A.channel, A.cashier_id, A.loyalty_member, 
              A.loyalty_id, A.loyalty_name, A.transaction_type, A.transaction_status, A.transaction_flag, 
              B.method, B.code, B.card_no, 
              CASE
                WHEN A.transaction_type = 'CANCEL' THEN B.amount * -1
                WHEN ((B.code = '16417') AND (B.amount > 0)) THEN B.amount * -1
                ELSE B.amount
              END AS amount,
              B.approval_code, B.flag, D.remark_payment
       FROM bonpayment B
       LEFT JOIN bon A ON B.bon_id = A.bon_id
       LEFT JOIN branch C ON A.store_no = C.branch_no
       LEFT JOIN flag_master D on B.flag = D.flag_id 
       WHERE B.bon_id = $1
         AND A.transaction_type NOT IN ('DEPOSIT')
         AND A.transaction_status = 'FINISH'
         AND B.flag NOT IN ('1', '2')
         AND A.pos_code NOT IN ('asd', 'qwe', 'zxc', 'T01', 'T02', 'fhy')
       GROUP BY B.line_id, B.bon_id, A.bon_date, A.bon_time, A.store_no, C.branch_name,
                A.transaction_no, A.pos_code, A.site_code, A.channel, A.cashier_id, A.loyalty_member, 
                A.loyalty_id, A.loyalty_name, A.transaction_type, A.transaction_status, A.transaction_flag, 
                B.method, B.code, B.card_no, B.amount, B.approval_code, B.flag, D.remark_payment `,
      [id],
    );

    if (!payments || payments.length === 0) {
      return;
    }

    const [totAmountRow] = await tx.query(`SELECT SUM(amount) AS tot_amount FROM bonpayment WHERE bon_id = $1`, [id]);
    const totAmount = Number(totAmountRow?.tot_amount) || 0;

    const hasSpecialCode = payments.some((p) => p.code === "20498" || p.code === "20492");

    let bonItems = [];
    let bebanRegularList = [];

    if (hasSpecialCode && totAmount !== 0) {
      bonItems = await tx.any(
        `SELECT A.store_no, B.class_no, B.sales_nett
                   FROM bonitem B
                 LEFT JOIN bon A ON B.bon_id = A.bon_id
                 WHERE A.bon_id = $1
                   AND A.transaction_type NOT IN ('DEPOSIT')
                   AND A.transaction_status = 'FINISH'
                   AND B.flag NOT IN ('1', '2')
                   AND A.pos_code NOT IN ('asd', 'qwe', 'zxc', 'T01', 'T02', 'fhy')`,
        [id],
      );

      const storeNos = Array.from(new Set(bonItems.map((i) => i.store_no)));

      if (storeNos.length > 0) {
        bebanRegularList = await tx.any(
          `SELECT store_no, brand_id AS class_no, percent_d, card_no, beban_metro, beban_vendor, beban_bank
             FROM beban_regular
            WHERE store_no = ANY($1)`,
          [storeNos],
        );
      }
    }

    const insertData = payments.map((gv) => {
      let beban_metro = 0;
      let beban_vendor = 0;
      let beban_bank = 0;

      const gvAmount = Number(gv.amount) || 0;
      const gvCardNo = String(gv.card_no || "").trim();
      const gvStoreNo = String(gv.store_no || "").trim();

      if ((gv.code === "20498" || gv.code === "20492") && totAmount !== 0) {
        const percentD = (gvAmount / totAmount) * 100;

        bonItems.forEach((item) => {
          const itemClassNo = String(item.class_no || "").trim();
          const grSlsNet = Number(item.sales_nett) || 0;

          const matchedBeban = bebanRegularList.find((b) => {
            const bStoreNo = String(b.store_no || "").trim();
            const bClassNo = String(b.class_no || "").trim();
            const bCardNo = String(b.card_no || "").trim();
            const bPercentD = Number(b.percent_d) || 0;

            return bStoreNo === gvStoreNo && bClassNo === itemClassNo && bCardNo === gvCardNo && Math.abs(bPercentD - percentD) < 0.0001;
          });

          if (matchedBeban) {
            const grBbMetro = Number(matchedBeban.beban_metro) || 0;
            const grBbVendor = Number(matchedBeban.beban_vendor) || 0;
            const grBbBank = Number(matchedBeban.beban_bank) || 0;

            const reCalc = (grSlsNet / totAmount) * gvAmount;

            const calc_bbmetro = Math.round(reCalc * (grBbMetro / percentD));
            const calc_bbvendor = Math.round(reCalc * (grBbVendor / percentD));
            const calc_bbbank = Math.round(reCalc * (grBbBank / percentD));

            beban_metro += calc_bbmetro;
            beban_vendor += calc_bbvendor;
            beban_bank += calc_bbbank;
          }
        });

        const totalBeban = beban_metro + beban_vendor + beban_bank;
        if (gvAmount !== totalBeban) {
          const diffCalc = gvAmount - totalBeban;
          beban_metro += diffCalc;
        }
      }

      return {
        line_id: gv.line_id,
        bon_id: gv.bon_id,
        bon_date: gv.bon_date,
        bon_time: gv.bon_time,
        store_no: gv.store_no,
        store_name: gv.store_name,
        transaction_no: gv.transaction_no,
        pos_code: gv.pos_code,
        site_id: gv.site_code,
        channel_id: gv.channel,
        cashier_id: gv.cashier_id,
        loyalty_member: gv.loyalty_member,
        loyalty_id: gv.loyalty_id,
        loyalty_name: gv.loyalty_name,
        transaction_type: gv.transaction_type,
        transaction_status: gv.transaction_status,
        transaction_flag: gv.transaction_flag,
        method: gv.method,
        code: gv.code,
        card_no: gv.card_no,
        amount: gvAmount,
        approval_code: gv.approval_code,
        flag: gv.flag,
        remark: gv.remark_payment,
        beban_metro_est: beban_metro,
        beban_vendor_est: beban_vendor,
        beban_bank_est: beban_bank,
        beban_metro_final: beban_metro,
        beban_vendor_final: beban_vendor,
        beban_bank_final: beban_bank,
      };
    });

    if (insertData.length > 0) {
      const cs = new pgp.helpers.ColumnSet(
        [
          "line_id",
          "bon_id",
          "bon_date",
          "bon_time",
          "store_no",
          "store_name",
          "transaction_no",
          "pos_code",
          "site_id",
          "channel_id",
          "cashier_id",
          "loyalty_member",
          "loyalty_id",
          "loyalty_name",
          "transaction_type",
          "transaction_status",
          "transaction_flag",
          "method",
          "code",
          "card_no",
          "amount",
          "approval_code",
          "flag",
          "remark",
          "beban_metro_est",
          "beban_vendor_est",
          "beban_bank_est",
          "beban_metro_final",
          "beban_vendor_final",
          "beban_bank_final",
        ],
        { table: "sumpayment" },
      );

      const query = pgp.helpers.insert(insertData, cs);
      await tx.none(query);
    }
  } catch (err) {
    throw err;
  }
}
