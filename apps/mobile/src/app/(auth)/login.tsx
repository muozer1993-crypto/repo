import { foldUsername } from '@koydum/shared';
import { Link, router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';

import { PendingInviteBanner } from '@/components/PendingInviteBanner';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ChooseServerCard, needsServerChoice } from '@/components/ChooseServerCard';
import { Input } from '@/components/Input';
import { Screen } from '@/components/Screen';
import { Text } from '@/components/Text';
import { ApiError } from '@/lib/api';
import { serverUrlIsEditable } from '@/lib/config';
import { deviceTimezone, useAuth } from '@/store/auth';
import { Colors, Spacing } from '@/theme';
import { announce } from '@/utils/a11y';

export default function LoginScreen() {
  const setSession = useAuth((s) => s.setSession);
  const makeClient = useAuth((s) => s.client);
  const serverUrl = useAuth((s) => s.serverUrl);
  const sessionEnded = useAuth((s) => s.sessionEnded);
  const sessionEndReason = useAuth((s) => s.sessionEndReason);
  const clearSessionEnded = useAuth((s) => s.clearSessionEnded);

  // Taken once: the note stays for this visit and is gone by the next one.
  // Without it, a phone that got a 401 simply showed this screen, and nobody
  // knew why they had been signed out. The server's own reason wins: after a
  // password change on another phone it says to sign in with the new one, and
  // "bir daha gir" alone sent people back to the old password.
  const [sessionNote] = useState(sessionEnded ? (sessionEndReason ?? 'Oturumun düşmüş, bir daha gir.') : null);
  useEffect(() => {
    if (sessionNote) clearSessionEnded();
  }, [sessionNote, clearSessionEnded]);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<TextInput>(null);
  const chooseFirst = needsServerChoice(serverUrl);

  /** Under the password, and read out: a screen reader's focus stays on the button. */
  const fail = (message: string) => {
    setError(message);
    announce(message);
  };

  const submit = async () => {
    setError(null);
    // the keyboard's "go" still reaches here while the button is disabled
    if (chooseFirst) {
      fail('Önce yukarıdan sunucuyu seç.');
      return;
    }
    // the spelling the server stores; toLowerCase() left a combining dot on the i of
    // "İsmail", and that name matched nobody
    const name = foldUsername(username);
    if (name.length < 3 || password.length < 6) {
      fail('Kullanıcı adı en az 3, şifre en az 6 karakter olmalı.');
      return;
    }
    setBusy(true);
    try {
      const result = await makeClient().login({ username: name, password });
      await setSession(result.token, result.me);
      // keep the server's idea of our timezone honest after travelling
      const tz = deviceTimezone();
      if (result.me.timezone !== tz) {
        try {
          const updated = await makeClient().withToken(result.token).updateMe({ timezone: tz });
          await setSession(result.token, updated);
        } catch {
          // not important enough to block the login
        }
      }
      router.replace('/(app)/(tabs)');
    } catch (err) {
      fail(
        err instanceof ApiError
          ? err.message
          : 'Giriş yapılamadı. Kullanıcı adını ve şifreni kontrol et.'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen glow scroll keyboard safeBottom contentStyle={styles.content}>
      <View style={styles.hero}>
        <Text variant="giant" style={styles.logo}>
          KOYDUM
        </Text>
        <Text variant="lead" muted center>
          Konuşmak bedava. Skorunu görelim.
        </Text>
      </View>

      {chooseFirst ? (
        <ChooseServerCard
          // A pasted invite on a phone that never chose a server is nearly always
          // somebody new: the form below would only answer "şifre yanlış". A
          // reinstall finds "Giriş yap" under the register form.
          onChosen={(code) => {
            if (code) router.replace('/(auth)/register');
          }}
        />
      ) : null}

      {sessionNote ? (
        <Card edgeColor={Colors.yellow}>
          <Text variant="small" bold>
            {sessionNote}
          </Text>
        </Card>
      ) : null}

      <PendingInviteBanner action="login" />

      <View style={styles.form}>
        <Input
          label="Kullanıcı adı"
          placeholder="mustafa"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="username"
          value={username}
          onChangeText={setUsername}
          returnKeyType="next"
          // "İleri" goes on to the password with the keyboard still up (on its own it only closed it)
          submitBehavior="submit"
          onSubmitEditing={() => passwordRef.current?.focus()}
        />
        <Input
          ref={passwordRef}
          label="Şifre"
          placeholder="••••••"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="current-password"
          value={password}
          onChangeText={setPassword}
          onSubmitEditing={submit}
          returnKeyType="go"
          error={error}
        />
        <Button
          title="Gir bakalım"
          size="lg"
          fullWidth
          loading={busy}
          disabled={chooseFirst}
          onPress={submit}
        />
        {chooseFirst ? (
          <Text variant="tiny" faint center>
            Önce sunucuyu seç
          </Text>
        ) : null}
      </View>

      <View style={styles.footer}>
        <Link href="/(auth)/register" asChild>
          <Text variant="small" style={styles.link}>
            Hesabın yok mu? <Text variant="small" color={Colors.accent} bold>Kaydol</Text>
          </Text>
        </Link>
        {/* no email, no reset link: the owner resets it with npm run yonet -- sifre */}
        <Text variant="tiny" faint style={styles.link}>
          Şifreni mi unuttun? Sunucuyu açan kankana yaz, sıfırlasın.
        </Text>
        {serverUrlIsEditable() ? (
          <Link href="/(auth)/server" asChild>
            <Text variant="tiny" faint style={styles.link}>
              Sunucu: {serverUrl.replace(/^https?:\/\//, '')} · değiştir
            </Text>
          </Link>
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { justifyContent: 'center', gap: Spacing.xxl, paddingVertical: Spacing.xxl },
  hero: { alignItems: 'center', gap: Spacing.sm },
  logo: { color: Colors.accent, letterSpacing: -2 },
  form: { gap: Spacing.lg },
  footer: { alignItems: 'center', gap: Spacing.md },
  link: { textAlign: 'center' },
});
