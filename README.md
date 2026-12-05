# Luisa 💗

App (web para iPhone y Android, y APK para Android) para guardar todo sobre Luisa: notas, recordatorios, fotos de momentos lindos
y un aviso **todos los días a las 6:00 a. m.** para darle los buenos días.

## Qué tiene

- **Inicio**: su nombre en grande, los días que llevan juntos, una racha de "buenos días" 🔥
  y mensajitos bonitos listos para copiar, compartir o mandar por WhatsApp.
- **Notas**: lo que le encanta, lo que no le gusta, ideas de regalo, planes, recuerdos y datos importantes
  (cumpleaños, tallas, flor favorita…). Con buscador y notas fijadas.
- **Recordatorios**: ☀️ buenos días a las 6:00, 💌 algo bonito a la 1:00 p. m. y 🌙 buenas noches a las 9:30 p. m.
  (todos se pueden cambiar). Crea los tuyos: una vez, diario, semanal, mensual o anual.
  Si guardas su cumpleaños y su aniversario en Ajustes, te avisa solo.
- **Fotos**: galería tipo polaroid con descripción y fecha. Se guardan dentro de la app.
- **Copia de seguridad** (Ajustes): guarda todo en un archivo, por ejemplo en Google Drive.

Todo se guarda en el celular y funciona sin internet. Si quieren, **los dos pueden usarla**
y ver las mismas notas, fotos y fechas (ver abajo).

## Cómo instalarla en iPhone (o cualquier celular, como página web)

1. Abre en **Safari**: https://jhonatanreynel864.github.io/luisaamor/
2. Toca **Compartir** (el cuadrito con la flecha) y luego **"Agregar a inicio"**.
3. Abre "Luisa" desde la pantalla de inicio: funciona a pantalla completa y sin internet.
4. Toca **"Agregar avisos a mi Calendario"** → **"Agregar todo"**. El Calendario del iPhone hará sonar
   el aviso de las **6:00 a. m.** y los demás, aunque la app esté cerrada.
   (Apple no deja que las páginas web programen notificaciones por sí solas; el Calendario sí.)

Tus notas y fotos se guardan en el iPhone, dentro de la app.

## Usar la app los dos (Luisa y tú)

Las notas, las fotos y las fechas especiales se comparten entre los dos celulares: lo que uno agrega,
edita o borra le aparece al otro. Los recordatorios son de cada quien.

1. En tu app: **Ajustes → Usar la app los dos → Crear código**.
2. Toca **"Enviar invitación a Luisa"** y mándaselo por WhatsApp.
3. Luisa instala la app (Safari → Compartir → "Agregar a inicio"), la abre y en
   **Ajustes → Tengo un código** escribe el código.

Sin internet se sigue usando normal; los cambios se envían cuando vuelve la conexión.

### Preparar la nube (una sola vez)

Los datos compartidos se guardan en Firebase Firestore (gratis para dos personas).

1. Entra a https://console.firebase.google.com con tu cuenta de Google y crea un proyecto
   (puedes desactivar Google Analytics).
2. En el proyecto: **Compilación → Firestore Database → Crear base de datos**, en **modo de producción**.
3. En la pestaña **Reglas**, borra lo que hay, pega el contenido de [`firestore.rules`](firestore.rules) y toca **Publicar**.
4. En **Configuración del proyecto** (engranaje) → **Tus apps** → ícono **`</>`** (Web), regístrala con el nombre "Luisa"
   y copia el bloque `firebaseConfig`.
5. Pega esos datos en [`src/firebase-config.js`](src/firebase-config.js). Al publicarse, aparece la opción en Ajustes.

Esos datos no son secretos (Firebase los pone en todas las páginas web). Lo que protege la información
son las reglas y el código de 12 letras y números que solo ustedes conocen.

## Cómo instalarla en Android (APK)

1. En el celular, entra a la pestaña **Releases** de este repositorio en GitHub
   (o a **Actions → la compilación más reciente → Artifacts**).
2. Descarga **Luisa.apk** y ábrelo.
3. Si Android lo pide, permite **"Instalar apps desconocidas"**.
4. Abre la app y toca **"Activar notificaciones"**.
5. Recomendado: Ajustes del teléfono → Apps → Luisa → Batería → **Sin restricciones**,
   para que el aviso de las 6:00 llegue puntual.

Para actualizar, instala el APK nuevo encima del anterior: las notas y fotos se conservan
(todas las versiones se firman con la misma llave, `android/app/luisa-debug.keystore`).

## Para desarrollar

```bash
npm install          # también aplica el parche de notificaciones (patches/)
npm run dev          # ver la app en el navegador
npm run sync         # construir y copiar a android/
cd android && ./gradlew assembleRelease
```

Hecha con [Capacitor](https://capacitorjs.com) + Vite. La gatita "Mimi" es un dibujo original.
El parche en `patches/` hace que los recordatorios repetidos usen alarmas exactas que despiertan el
celular, para que el de las 6:00 no se retrase cuando el teléfono está en reposo.
