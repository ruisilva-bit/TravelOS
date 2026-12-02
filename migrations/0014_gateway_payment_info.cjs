// The public payment block of an accepted proposal (Task 12 fix round). After a customer accepts, the website
// page shows where to pay the deposit. IBAN and payment instructions are public by design for that one purpose,
// so the worker may read exactly those two columns of the quote's agency through this narrow definer function
// (it still has no table privilege). Nothing else of the agency profile is returned.
// Applied migrations are never edited.

exports.up = (pgm) => {
  pgm.sql(String.raw`
    CREATE FUNCTION job_runtime.read_gateway_payment_info(p_quote_id uuid)
      RETURNS TABLE (iban text, "paymentInstructions" text)
      LANGUAGE sql SECURITY DEFINER
      SET search_path TO 'pg_catalog'
      AS $$
        SELECT agency."iban", agency."paymentInstructions"
          FROM "sales"."quote" AS quote
          JOIN "organization"."agency" AS agency ON agency."id" = quote."agencyId"
         WHERE quote."id" = p_quote_id
      $$;

    REVOKE EXECUTE ON FUNCTION job_runtime.read_gateway_payment_info(uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION job_runtime.read_gateway_payment_info(uuid) TO travelos_worker_runtime;
    COMMENT ON FUNCTION job_runtime.read_gateway_payment_info(uuid) IS 'Worker-scoped read of the agency IBAN and payment instructions for the public payment block of an accepted proposal.';
  `);
};

exports.down = () => {
  throw new Error(
    "0014_gateway_payment_info is forward-only: restore a backup or roll forward with a new migration",
  );
};
