import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js/+esm';

// Configuration Supabase
// Remplacer par vos vraies valeurs provenant du back-office Supabase
const SUPABASE_URL = 'https://votre-projet.supabase.co';
const SUPABASE_ANON_KEY = 'votre-cle-anon';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
