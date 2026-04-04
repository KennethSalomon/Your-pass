import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js/+esm';

// Configuration Supabase
// Remplacer par vos vraies valeurs provenant du back-office Supabase
const SUPABASE_URL = 'https://vbzjpgxnbkvoltcmvfcw.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_glwtaDTHB7mi5clSUbbJjA_s_jIjVzp';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
