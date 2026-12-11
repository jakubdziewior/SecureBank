CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = auth.uid() AND role = 'admin'
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

REVOKE ALL ON FUNCTION public.mfa_satisfied() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mfa_satisfied() TO authenticated;

REVOKE ALL ON public.profiles, public.accounts, public.transactions, public.audit_logs FROM anon;

DROP POLICY IF EXISTS "audit_logs_insert_all" ON public.audit_logs;
REVOKE INSERT, UPDATE, DELETE ON public.audit_logs FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
    v_client_number VARCHAR(10);
    v_account_number VARCHAR(40);
    v_digits TEXT;
BEGIN
    v_client_number := new.raw_user_meta_data->>'client_number';
    IF v_client_number IS NULL OR v_client_number !~ '^\d{8}$' THEN
        v_client_number := LPAD(FLOOR(10000000 + RANDOM() * 90000000)::TEXT, 8, '0');
    END IF;

    v_digits := REGEXP_REPLACE(COALESCE(new.raw_user_meta_data->>'account_number', ''), '[^0-9]', '', 'g');
    IF v_digits ~ '^\d{2}10500099\d{16}$'
       AND (SUBSTR(v_digits, 3) || '2521' || SUBSTR(v_digits, 1, 2))::NUMERIC % 97 = 1 THEN
        v_account_number := public.build_nrb(SUBSTR(v_digits, 3));
    ELSE
        v_account_number := public.build_nrb(
            '10500099'
            || LPAD(FLOOR(1000 + RANDOM() * 8999)::TEXT, 4, '0')
            || LPAD(FLOOR(1000 + RANDOM() * 8999)::TEXT, 4, '0')
            || LPAD(FLOOR(1000 + RANDOM() * 8999)::TEXT, 4, '0')
            || LPAD(FLOOR(1000 + RANDOM() * 8999)::TEXT, 4, '0')
        );
    END IF;

    INSERT INTO public.profiles (id, first_name, last_name, pesel, client_number, role)
    VALUES (
        new.id,
        LEFT(COALESCE(new.raw_user_meta_data->>'first_name', 'Użytkownik'), 100),
        LEFT(COALESCE(new.raw_user_meta_data->>'last_name', 'SecureBank'), 100),
        COALESCE(new.raw_user_meta_data->>'pesel', '00000000000'),
        v_client_number,
        'client'
    )
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.accounts (user_id, account_number, currency, balance, daily_limit)
    VALUES (new.id, v_account_number, 'PLN', 1000.00, 5000.00)
    ON CONFLICT DO NOTHING;

    RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

NOTIFY pgrst, 'reload schema';
