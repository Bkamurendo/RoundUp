import * as ImagePicker from 'expo-image-picker';
import { Stack } from 'expo-router';
import { useState } from 'react';
import { Button, Card, ErrorText, Field, H1, H2, Muted, Notice, Screen } from '../../components/ui';
import { ApiError } from '../../lib/api-client';
import { useSession } from '../../lib/session';

type Doc = { uri: string; mimeType: string };

export default function KycScreen() {
  const { api, kyc, goNext } = useSession();
  const [fullName, setFullName] = useState('');
  const [dob, setDob] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [idImage, setIdImage] = useState<Doc | null>(null);
  const [selfie, setSelfie] = useState<Doc | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rejected = kyc?.latestCase?.status === 'REJECTED';

  // Small JPEGs keep uploads cheap on mobile data.
  const pick = async (set: (d: Doc) => void, camera: boolean) => {
    const opts: ImagePicker.ImagePickerOptions = {
      mediaTypes: ['images'],
      quality: 0.5,
      allowsEditing: false,
    };
    const res = camera
      ? await ImagePicker.launchCameraAsync(opts)
      : await ImagePicker.launchImageLibraryAsync(opts);
    const a = res.canceled ? undefined : res.assets[0];
    if (a) set({ uri: a.uri, mimeType: a.mimeType ?? 'image/jpeg' });
  };

  const upload = async (kind: 'ID_IMAGE' | 'SELFIE', doc: Doc): Promise<string> => {
    const contentType = ['image/jpeg', 'image/png', 'image/webp'].includes(doc.mimeType)
      ? doc.mimeType
      : 'image/jpeg';
    const slot = await api.post<{ uploadId: string; url: string; headers: Record<string, string> }>(
      '/v1/kyc/uploads',
      { kind, contentType },
    );
    const blob = await (await fetch(doc.uri)).blob();
    const put = await fetch(slot.url, { method: 'PUT', headers: slot.headers, body: blob });
    if (!put.ok) throw new Error('Upload failed. Please try again.');
    return slot.uploadId;
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const docs =
        idImage && selfie
          ? {
              idImageUploadId: await upload('ID_IMAGE', idImage),
              selfieUploadId: await upload('SELFIE', selfie),
            }
          : {};
      await api.post('/v1/kyc', { fullName, dob, idNumber, ...docs });
      await goNext();
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong');
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Step 3 of 4 · Identity' }} />
      <H1>Verify your identity</H1>
      {rejected ? (
        <Notice tone="warn">
          We couldn't verify your last details
          {kyc?.latestCase?.resultReason ? ` (${kyc.latestCase.resultReason})` : ''}. Please check
          them and try again.
        </Notice>
      ) : null}
      <Muted>Required by law before you can invest. Your ID number is encrypted.</Muted>
      <Field
        label="Full name (as on your ID)"
        value={fullName}
        onChangeText={setFullName}
        autoComplete="name"
        testID="kyc-name"
      />
      <Field
        label="Date of birth"
        value={dob}
        onChangeText={setDob}
        placeholder="YYYY-MM-DD"
        hint="For example 1990-04-12. You must be 18 or older."
        testID="kyc-dob"
      />
      <Field
        label="National ID number"
        value={idNumber}
        onChangeText={setIdNumber}
        autoCapitalize="characters"
        placeholder="63-123456A78"
        testID="kyc-id"
      />
      <Card>
        <H2>Optional: higher limit</H2>
        <Muted>
          Add a photo of your ID and a selfie to invest up to {`US$1,000`} a month instead of
          US$100.
        </Muted>
        <Button
          title={idImage ? 'ID photo added ✓' : 'Add ID photo'}
          variant="secondary"
          onPress={() => pick(setIdImage, false)}
        />
        <Button
          title={selfie ? 'Selfie added ✓' : 'Take a selfie'}
          variant="secondary"
          onPress={() => pick(setSelfie, true)}
        />
      </Card>
      <ErrorText>{error}</ErrorText>
      <Button
        title="Submit"
        onPress={submit}
        busy={busy}
        disabled={
          fullName.trim().length < 3 ||
          !/^\d{4}-\d{2}-\d{2}$/.test(dob) ||
          idNumber.trim().length < 8 ||
          !!idImage !== !!selfie
        }
        testID="kyc-submit"
      />
    </Screen>
  );
}
